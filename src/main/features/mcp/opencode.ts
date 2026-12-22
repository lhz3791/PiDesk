/**
 * Lossless reader/writer for OpenCode's user-level MCP configuration inside
 * `$XDG_CONFIG_HOME/opencode/opencode.json` (or `.jsonc`). Supports both
 * OpenCode's current `mcp.servers` schema and legacy flat `mcp.<name>` entries
 * while preserving `mcp.timeout`, `$schema`, `provider`, `model`, and all
 * unknown keys.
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

function isSingleServerEntry(value: RawObject): boolean {
	return (
		value.type === "local" ||
		value.type === "remote" ||
		typeof value.url === "string" ||
		Array.isArray(value.command) ||
		typeof value.command === "string"
	);
}

interface McpLayout {
	mcp: RawObject;
	hasV2Container: boolean;
	v2Servers: RawObject | undefined;
	legacyKeys: Set<string>;
}

function readMcpLayout(raw: RawObject): McpLayout {
	if (raw.mcp !== undefined && !isRecord(raw.mcp)) {
		throw new Error("mcp in opencode.json must be an object");
	}
	const mcp: RawObject = raw.mcp ? { ...raw.mcp } : {};
	let hasV2Container = false;
	let v2Servers: RawObject | undefined;
	if (Object.hasOwn(mcp, "servers") && mcp.servers !== undefined) {
		const rawServers = mcp.servers;
		if (!isRecord(rawServers)) {
			throw new Error("mcp.servers in opencode.json must be an object");
		}
		// A legacy server literally named "servers" has server fields (`type`, `command`, `url`).
		if (!isSingleServerEntry(rawServers)) {
			hasV2Container = true;
			v2Servers = { ...rawServers };
		}
	}
	const legacyKeys = new Set<string>();
	for (const [key, value] of Object.entries(mcp)) {
		if (!isRecord(value)) continue;
		if (key === "servers" && hasV2Container) continue;
		// Preserve OpenCode v2's `mcp.timeout: { startup?, catalog?, execution? }` object.
		if (key === "timeout" && !isSingleServerEntry(value)) continue;
		legacyKeys.add(key);
	}
	return { mcp, hasV2Container, v2Servers, legacyKeys };
}

function hasV2Server(layout: McpLayout, name: string): boolean {
	return Boolean(
		layout.hasV2Container &&
		layout.v2Servers &&
		Object.hasOwn(layout.v2Servers, name) &&
		isRecord(layout.v2Servers[name]),
	);
}

function hasServer(layout: McpLayout, name: string): boolean {
	return hasV2Server(layout, name) || layout.legacyKeys.has(name);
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
	const cwd = typeof entry.cwd === "string" && entry.cwd.trim() ? entry.cwd.trim() : undefined;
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
		...(cwd ? { cwd } : {}),
		...(url ? { url } : {}),
		...(headers ? { headers } : {}),
		...(timeout !== undefined ? { timeout } : {}),
	};
}

function summarize(path: string, exists: boolean, raw: RawObject): McpConfig {
	const layout = readMcpLayout(raw);
	const merged = new Map<string, RawObject>();
	for (const key of layout.legacyKeys) {
		const value = layout.mcp[key];
		if (isRecord(value)) merged.set(key, value);
	}
	if (layout.v2Servers) {
		for (const [key, value] of Object.entries(layout.v2Servers)) {
			if (isRecord(value)) merged.set(key, value);
		}
	}
	const servers = Array.from(merged.entries())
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
	const layout = readMcpLayout(doc.raw);
	const previousName = input.previousName?.trim();
	if (previousName && !hasServer(layout, previousName)) {
		throw new Error(`Unknown MCP server "${previousName}"`);
	}
	if ((!previousName || previousName !== name) && hasServer(layout, name)) {
		throw new Error(`An MCP server named "${name}" already exists`);
	}
	const useV2 = previousName
		? hasV2Server(layout, previousName)
		: layout.hasV2Container || layout.legacyKeys.size === 0;
	const sourceMap = useV2 ? layout.v2Servers : layout.mcp;
	const prior =
		previousName && sourceMap && Object.hasOwn(sourceMap, previousName) && isRecord(sourceMap[previousName])
			? sourceMap[previousName]
			: {};
	const next: RawObject = { ...prior };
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
		const cwd = input.cwd?.trim();
		if (cwd) next.cwd = cwd;
		else delete next.cwd;
	} else {
		const url = input.url?.trim();
		if (!url || !/^https?:\/\//i.test(url)) throw new Error("A valid http(s) URL is required for HTTP MCP servers");
		next.type = "remote";
		next.url = url;
		delete next.command;
		delete next.args;
		delete next.environment;
		delete next.cwd;
		const headers = cleanMap(input.headers);
		if (Object.keys(headers).length) next.headers = headers;
		else delete next.headers;
	}
	const resolvedEnabled =
		input.enabled !== undefined ? input.enabled : prior.enabled !== false && prior.disabled !== true;
	if (useV2) {
		// OpenCode v2 `mcp.servers` entries disallow `enabled` (`additionalProperties: false`).
		delete next.enabled;
		if (!resolvedEnabled) next.disabled = true;
		else delete next.disabled;
	} else {
		delete next.disabled;
		next.enabled = resolvedEnabled;
	}

	const mcp: RawObject = { ...layout.mcp };
	if (useV2) {
		const nextV2: RawObject = layout.v2Servers ? { ...layout.v2Servers } : {};
		if (previousName && previousName !== name) delete nextV2[previousName];
		nextV2[name] = next;
		mcp.servers = nextV2;
	} else {
		if (previousName && previousName !== name) delete mcp[previousName];
		mcp[name] = next;
	}
	const raw = { ...doc.raw, mcp };
	writeRaw(path, raw);
	return summarize(path, true, raw);
}

export function deleteOpenCodeMcp(name: string, path = opencodeConfigPath()): McpConfig {
	const doc = readRaw(path);
	if (!doc.exists) return summarize(path, false, doc.raw);
	const layout = readMcpLayout(doc.raw);
	const inV2 = hasV2Server(layout, name);
	const inLegacy = layout.legacyKeys.has(name);
	if (!inV2 && !inLegacy) throw new Error(`MCP server "${name}" was not found`);
	const mcp: RawObject = { ...layout.mcp };
	if (inV2 && layout.v2Servers) {
		const nextV2: RawObject = { ...layout.v2Servers };
		delete nextV2[name];
		mcp.servers = nextV2;
	}
	if (inLegacy) delete mcp[name];
	const raw = { ...doc.raw, mcp };
	writeRaw(path, raw);
	return summarize(path, true, raw);
}

export function setOpenCodeMcpEnabled(name: string, enabled: boolean, path = opencodeConfigPath()): McpConfig {
	const doc = readRaw(path);
	const layout = readMcpLayout(doc.raw);
	const mcp: RawObject = { ...layout.mcp };
	if (hasV2Server(layout, name) && layout.v2Servers) {
		const existing = layout.v2Servers[name] as RawObject;
		const next: RawObject = { ...existing };
		delete next.enabled;
		if (!enabled) next.disabled = true;
		else delete next.disabled;
		mcp.servers = { ...layout.v2Servers, [name]: next };
	} else if (layout.legacyKeys.has(name) && isRecord(mcp[name])) {
		const next: RawObject = { ...(mcp[name] as RawObject), enabled };
		delete next.disabled;
		mcp[name] = next;
	} else {
		throw new Error(`MCP server "${name}" was not found`);
	}
	const raw = { ...doc.raw, mcp };
	writeRaw(path, raw);
	return summarize(path, true, raw);
}
