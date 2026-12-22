/**
 * Lossless reader/writer for OpenCode's user-level MCP configuration inside
 * `$XDG_CONFIG_HOME/opencode/opencode.json` (preserving `$schema`, `provider`,
 * `model`, and all unknown keys).
 */
import type { McpConfig, McpServerInput, McpServerSummary, McpTransport } from "@shared/protocol/types";

import {
	isPlainRecord as isRecord,
	opencodeConfigPath,
	readOpenCodeConfig as readRaw,
	writeOpenCodeConfig as writeRaw,
	type RawObject,
} from "../../platform/opencode-config";

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

export { opencodeConfigPath };

function mcpMap(raw: RawObject): RawObject {
	const mcp = raw.mcp;
	if (mcp === undefined) return {};
	if (!isRecord(mcp)) throw new Error("mcp in opencode.json must be an object");
	return mcp;
}

function stringMap(value: unknown): Record<string, string> | undefined {
	if (!isRecord(value)) return undefined;
	const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
	return entries.length ? Object.fromEntries(entries) : undefined;
}

function summarizeEntry(name: string, value: unknown): McpServerSummary {
	const entry = isRecord(value) ? value : {};
	const isRemote = entry.type === "remote" || (entry.type !== "local" && typeof entry.url === "string");
	const transport: McpTransport = isRemote ? "http" : "stdio";
	const enabled = entry.enabled !== false && entry.disabled !== true;

	let command: string | undefined;
	let args: string[] | undefined;
	if (Array.isArray(entry.command)) {
		const parts = entry.command.filter((item): item is string => typeof item === "string");
		command = parts[0];
		args = parts.length > 1 ? parts.slice(1) : undefined;
	} else if (typeof entry.command === "string") {
		command = entry.command;
		if (Array.isArray(entry.args)) {
			const parts = entry.args.filter((item): item is string => typeof item === "string");
			args = parts.length ? parts : undefined;
		}
	}
	const env = stringMap(entry.environment ?? entry.env);
	const url = typeof entry.url === "string" && entry.url.trim() ? entry.url.trim() : undefined;
	const headers = stringMap(entry.headers);
	const timeout = typeof entry.timeout === "number" && Number.isFinite(entry.timeout) ? entry.timeout : undefined;

	return {
		name,
		enabled,
		transport,
		exposure: "direct",
		...(command ? { command } : {}),
		...(args ? { args } : {}),
		...(env ? { env } : {}),
		...(url ? { url } : {}),
		...(headers ? { headers } : {}),
		...(timeout !== undefined ? { timeout } : {}),
	};
}

function summarize(path: string, exists: boolean, raw: RawObject): McpConfig {
	const servers = Object.entries(mcpMap(raw))
		.filter(([, value]) => isRecord(value))
		.map(([name, value]) => summarizeEntry(name, value))
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
	return { path, exists, servers };
}

function cleanMap(value: unknown): Record<string, string> {
	if (!isRecord(value)) return {};
	return Object.fromEntries(
		Object.entries(value)
			.filter((entry): entry is [string, string] => typeof entry[1] === "string" && Boolean(entry[0].trim()))
			.map(([k, v]) => [k.trim(), v]),
	);
}

export function listOpenCodeMcp(path = opencodeConfigPath()): McpConfig {
	const doc = readRaw(path);
	return summarize(path, doc.exists, doc.raw);
}

export function saveOpenCodeMcp(input: McpServerInput, path = opencodeConfigPath()): McpConfig {
	const name = input.name.trim();
	if (!NAME.test(name)) {
		throw new Error("MCP server names may contain only letters, digits, _ and -");
	}
	const doc = readRaw(path);
	const servers: RawObject = { ...mcpMap(doc.raw) };
	const previousName = input.previousName?.trim();
	if (previousName && !Object.hasOwn(servers, previousName)) {
		throw new Error(`Unknown MCP server "${previousName}"`);
	}
	if ((!previousName || previousName !== name) && Object.hasOwn(servers, name)) {
		throw new Error(`An MCP server named "${name}" already exists`);
	}
	const prior = previousName && isRecord(servers[previousName]) ? servers[previousName] : {};
	const next: RawObject = { ...prior };
	delete next.disabled;
	delete next.env;
	if (input.transport === "stdio") {
		const cmd = input.command?.trim();
		if (!cmd) throw new Error("Command is required for stdio MCP servers");
		const args = Array.isArray(input.args) ? input.args.filter((a) => typeof a === "string") : [];
		next.type = "local";
		next.command = [cmd, ...args];
		delete next.args;
		delete next.url;
		delete next.headers;
		delete next.oauth;
		const env = cleanMap(input.env);
		if (Object.keys(env).length) next.environment = env;
		else delete next.environment;
	} else {
		const url = input.url?.trim();
		if (!url || !/^https?:\/\//i.test(url)) throw new Error("A valid http(s) URL is required for HTTP MCP servers");
		next.type = "remote";
		next.url = url;
		delete next.command;
		delete next.args;
		delete next.environment;
		const headers = cleanMap(input.headers);
		if (Object.keys(headers).length) next.headers = headers;
		else delete next.headers;
	}
	next.enabled = input.enabled !== undefined ? input.enabled : prior.enabled !== false && prior.disabled !== true;

	if (previousName && previousName !== name) delete servers[previousName];
	servers[name] = next;
	const raw = { ...doc.raw, mcp: servers };
	writeRaw(path, raw);
	return summarize(path, true, raw);
}

export function deleteOpenCodeMcp(name: string, path = opencodeConfigPath()): McpConfig {
	const doc = readRaw(path);
	if (!doc.exists) return summarize(path, false, doc.raw);
	const servers: RawObject = { ...mcpMap(doc.raw) };
	if (!Object.hasOwn(servers, name)) throw new Error(`MCP server "${name}" was not found`);
	delete servers[name];
	const raw = { ...doc.raw, mcp: servers };
	writeRaw(path, raw);
	return summarize(path, true, raw);
}

export function setOpenCodeMcpEnabled(name: string, enabled: boolean, path = opencodeConfigPath()): McpConfig {
	const doc = readRaw(path);
	const servers: RawObject = { ...mcpMap(doc.raw) };
	const existing = Object.hasOwn(servers, name) ? servers[name] : undefined;
	if (!isRecord(existing)) throw new Error(`MCP server "${name}" was not found`);
	const next: RawObject = { ...existing, enabled };
	delete next.disabled;
	servers[name] = next;
	const raw = { ...doc.raw, mcp: servers };
	writeRaw(path, raw);
	return summarize(path, true, raw);
}
