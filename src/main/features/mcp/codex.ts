/**
 * Lossless reader/writer for Codex CLI's user-level MCP servers in
 * `$CODEX_HOME/config.toml` (`[mcp_servers.<name>]`).
 */
import type { McpConfig, McpServerInput, McpServerSummary, McpTransport } from "@shared/protocol/types";

import {
	codexConfigPath,
	getTable,
	isSafeTomlKey,
	isTomlTable,
	parseCodexToml,
	readCodexConfigText,
	renderTomlTable,
	replaceTableGroup,
	writeCodexConfigText,
	type TomlTable,
} from "../../platform/codex-toml";

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

function stringRecord(value: unknown): Record<string, string> | undefined {
	if (!isTomlTable(value)) return undefined;
	const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
	return entries.length ? Object.fromEntries(entries) : undefined;
}

function cleanMap(value: unknown): Record<string, string> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>)
			.filter((entry): entry is [string, string] => typeof entry[1] === "string" && Boolean(entry[0].trim()))
			.map(([k, v]) => [k.trim(), v]),
	);
}

function summarizeEntry(name: string, table: TomlTable): McpServerSummary {
	const hasUrl = typeof table.url === "string" && table.url.trim().length > 0;
	const hasCmd = typeof table.command === "string" && table.command.trim().length > 0;
	const transport: McpTransport = hasUrl && !hasCmd ? "http" : "stdio";
	const enabled = table.enabled !== false;
	const args = Array.isArray(table.args)
		? table.args.filter((item): item is string => typeof item === "string")
		: undefined;
	const env = stringRecord(table.env);
	const headers = stringRecord(table.http_headers);
	const timeout =
		typeof table.startup_timeout_sec === "number" && Number.isFinite(table.startup_timeout_sec)
			? table.startup_timeout_sec
			: undefined;

	return {
		name,
		enabled,
		transport,
		exposure: "direct",
		...(hasCmd ? { command: table.command as string } : {}),
		...(args?.length ? { args } : {}),
		...(env ? { env } : {}),
		...(hasUrl ? { url: (table.url as string).trim() } : {}),
		...(headers ? { headers } : {}),
		...(timeout !== undefined ? { timeout } : {}),
	};
}

function summarize(path: string, exists: boolean, text: string): McpConfig {
	const doc = parseCodexToml(text);
	const map = getTable(doc, ["mcp_servers"]) ?? {};
	const servers = Object.entries(map)
		.filter((entry): entry is [string, TomlTable] => isTomlTable(entry[1]))
		.map(([name, table]) => summarizeEntry(name, table))
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
	return { path, exists, servers };
}

export function listCodexMcp(path = codexConfigPath()): McpConfig {
	const file = readCodexConfigText(path);
	return summarize(path, file.exists, file.text);
}

export function saveCodexMcp(input: McpServerInput, path = codexConfigPath()): McpConfig {
	const name = input.name.trim();
	if (!NAME.test(name)) {
		throw new Error("MCP server names may contain only letters, digits, _ and -");
	}
	const file = readCodexConfigText(path);
	const doc = parseCodexToml(file.text);
	const map = getTable(doc, ["mcp_servers"]) ?? {};
	const previousName = input.previousName?.trim();
	if (previousName && (!isSafeTomlKey(previousName) || !Object.hasOwn(map, previousName))) {
		throw new Error(`Unknown MCP server "${previousName}"`);
	}
	if ((!previousName || previousName !== name) && Object.hasOwn(map, name)) {
		throw new Error(`An MCP server named "${name}" already exists`);
	}
	const priorRaw = previousName && isTomlTable(map[previousName]) ? map[previousName] : undefined;
	const next: TomlTable = isTomlTable(priorRaw) ? { ...priorRaw } : {};

	if (input.transport === "stdio") {
		const cmd = input.command?.trim();
		if (!cmd) throw new Error("Command is required for stdio MCP servers");
		const args = Array.isArray(input.args) ? input.args.filter((a) => typeof a === "string") : [];
		next.command = cmd;
		if (args.length) next.args = args;
		else delete next.args;
		delete next.url;
		delete next.http_headers;
		delete next.bearer_token_env_var;
		delete next.env_http_headers;
		const env = cleanMap(input.env);
		if (Object.keys(env).length) next.env = env;
		else delete next.env;
	} else {
		const url = input.url?.trim();
		if (!url || !/^https?:\/\//i.test(url)) {
			throw new Error("A valid http(s) URL is required for HTTP MCP servers");
		}
		next.url = url;
		delete next.command;
		delete next.args;
		delete next.env;
		delete next.cwd;
		delete next.env_vars;
		const headers = cleanMap(input.headers);
		if (Object.keys(headers).length) next.http_headers = headers;
		else delete next.http_headers;
	}
	next.enabled = input.enabled !== undefined ? input.enabled : next.enabled !== false;

	let updated = file.text;
	if (previousName && previousName !== name) {
		updated = replaceTableGroup(updated, ["mcp_servers", previousName], null);
	}
	updated = replaceTableGroup(updated, ["mcp_servers", name], renderTomlTable(["mcp_servers", name], next));
	writeCodexConfigText(path, updated);
	return summarize(path, true, updated);
}

export function deleteCodexMcp(name: string, path = codexConfigPath()): McpConfig {
	const file = readCodexConfigText(path);
	if (!file.exists) return summarize(path, false, "");
	const doc = parseCodexToml(file.text);
	const map = getTable(doc, ["mcp_servers"]) ?? {};
	if (!isSafeTomlKey(name) || !Object.hasOwn(map, name)) {
		throw new Error(`MCP server "${name}" was not found`);
	}
	const updated = replaceTableGroup(file.text, ["mcp_servers", name], null);
	writeCodexConfigText(path, updated);
	return summarize(path, true, updated);
}

export function setCodexMcpEnabled(name: string, enabled: boolean, path = codexConfigPath()): McpConfig {
	const file = readCodexConfigText(path);
	const doc = parseCodexToml(file.text);
	const map = getTable(doc, ["mcp_servers"]) ?? {};
	const existing = isSafeTomlKey(name) && Object.hasOwn(map, name) ? getTable(doc, ["mcp_servers", name]) : undefined;
	if (!existing) throw new Error(`MCP server "${name}" was not found`);
	const next: TomlTable = { ...existing, enabled };
	const updated = replaceTableGroup(file.text, ["mcp_servers", name], renderTomlTable(["mcp_servers", name], next));
	writeCodexConfigText(path, updated);
	return summarize(path, true, updated);
}
