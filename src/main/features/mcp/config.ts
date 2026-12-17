/**
 * pi's user-level MCP configuration, kept as the JSON pi itself reads.
 *
 * Only the fields the settings form edits are modelled; the rest of each entry
 * (`exposure`, `oauth`, `toolExposure`, …) stays in the document and is written
 * back untouched. One shared parser/serializer keeps the local and remote paths
 * from growing two ideas of the file format.
 */
import type { McpConfig, McpExposure, McpServerInput, McpServerSummary, McpTransport } from "@shared/protocol/types";

/** pi's user-level MCP file, relative to the agent data directory. */
export const MCP_FILE = "mcp.json";

/** Server names become `mcp__<server>__<tool>`, so only word characters are safe. */
const NAME = /^[A-Za-z0-9_-]+$/;
const MAX_NAME_LENGTH = 64;

const EXPOSURES: readonly McpExposure[] = ["codemode", "deferred", "direct", "hidden"];

type RawEntry = Record<string, unknown>;

/** A parsed `mcp.json` with the raw document kept for round-tripping. */
export interface McpDocument {
	path: string;
	exists: boolean;
	raw: RawEntry;
}

function isRecord(value: unknown): value is RawEntry {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function serversOf(raw: RawEntry): RawEntry {
	const servers = raw.mcpServers;
	if (servers === undefined) return {};
	if (!isRecord(servers)) throw new Error("mcpServers in mcp.json must be an object");
	return servers;
}

function text(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed || undefined;
}

function stringList(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const entries = value.filter((entry): entry is string => typeof entry === "string");
	return entries.length ? entries : undefined;
}

function stringMap(value: unknown): Record<string, string> | undefined {
	if (!isRecord(value)) return undefined;
	const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
	return entries.length ? Object.fromEntries(entries) : undefined;
}

function numberValue(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** `codemode-deferred` is pi's accepted alias for the default mode. */
function exposureOf(value: unknown): McpExposure | undefined {
	if (value === "codemode-deferred") return "codemode";
	return EXPOSURES.find((mode) => mode === value);
}

function toolExposureOf(value: unknown): Record<string, McpExposure> | undefined {
	if (!isRecord(value)) return undefined;
	const entries: Array<[string, McpExposure]> = [];
	for (const [key, mode] of Object.entries(value)) {
		const exposure = exposureOf(mode);
		if (key.trim() && exposure) entries.push([key.trim(), exposure]);
	}
	return entries.length ? Object.fromEntries(entries) : undefined;
}

function transportOf(entry: RawEntry): McpTransport {
	// `command` selects stdio and `url` selects HTTP; without either, stdio is
	// the only shape the form can repair.
	return typeof entry.command === "string" ? "stdio" : typeof entry.url === "string" ? "http" : "stdio";
}

/** One entry as the settings list and form need it. */
function summarizeServer(name: string, value: unknown): McpServerSummary {
	const entry = isRecord(value) ? value : {};
	const command = text(entry.command);
	const url = text(entry.url);
	const args = stringList(entry.args);
	const env = stringMap(entry.env);
	const headers = stringMap(entry.headers);
	const cwd = text(entry.cwd);
	const timeout = numberValue(entry.timeout);
	const description = text(entry.description);
	const toolExposure = toolExposureOf(entry.toolExposure);
	return {
		name,
		enabled: entry.enabled !== false,
		transport: transportOf(entry),
		exposure: exposureOf(entry.exposure) ?? "codemode",
		...(toolExposure ? { toolExposure } : {}),
		...(command ? { command } : {}),
		...(args ? { args } : {}),
		...(env ? { env } : {}),
		...(cwd ? { cwd } : {}),
		...(url ? { url } : {}),
		...(headers ? { headers } : {}),
		...(timeout !== undefined ? { timeout } : {}),
		...(description ? { description } : {}),
	};
}

/** The renderer view of a document; the raw entry never crosses IPC. */
export function summarizeMcpDocument(document: McpDocument): McpConfig {
	const servers = Object.entries(serversOf(document.raw))
		.filter(([, value]) => isRecord(value))
		.map(([name, value]) => summarizeServer(name, value))
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
	return { path: document.path, exists: document.exists, servers };
}

/** Parses the bytes of an `mcp.json`; a corrupt file is reported, never replaced. */
export function parseMcpDocument(path: string, source: string, exists = true): McpDocument {
	if (!exists) return { path, exists: false, raw: { mcpServers: {} } };
	if (!source.trim()) throw new Error(`${path} is empty`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(source);
	} catch {
		throw new Error(`${path} is not valid JSON`);
	}
	if (!isRecord(parsed)) throw new Error(`${path} must contain a JSON object`);
	const raw: RawEntry = { ...parsed };
	// Validate the shape now so a corrupt file is reported by the list instead of
	// failing halfway through an edit.
	serversOf(raw);
	return { path, exists: true, raw };
}

export function serializeMcpDocument(raw: RawEntry): string {
	return `${JSON.stringify(raw, null, 2)}\n`;
}

/** pi treats names that differ only in `-` and `_` as the same server. */
function sameServerName(a: string, b: string): boolean {
	return a.replace(/_/g, "-") === b.replace(/_/g, "-");
}

function assertName(name: string): void {
	if (!NAME.test(name) || name.length > MAX_NAME_LENGTH) {
		throw new Error("MCP server names may contain only letters, digits, _ and -");
	}
}

function cleanText(value: unknown): string | undefined {
	return typeof value === "string" ? text(value) : undefined;
}

function cleanArgs(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function cleanMap(value: unknown): Record<string, string> {
	if (!isRecord(value)) return {};
	const entries = Object.entries(value).filter(
		(entry): entry is [string, string] => typeof entry[1] === "string" && Boolean(entry[0].trim()),
	);
	return Object.fromEntries(entries.map(([key, entry]) => [key.trim(), entry]));
}

function cleanToolExposure(value: unknown): Record<string, McpExposure> | null {
	if (!isRecord(value)) return null;
	const entries: Array<[string, McpExposure]> = [];
	for (const [key, mode] of Object.entries(value)) {
		const exposure = exposureOf(mode);
		if (!exposure) throw new Error(`Unknown MCP exposure mode for "${key}"`);
		if (key.trim()) entries.push([key.trim(), exposure]);
	}
	return Object.fromEntries(entries);
}

/**
 * Applies the form's fields to the raw entry, preserving everything it did not
 * edit. A rename moves the key; the old key is removed only after the new entry
 * is known to be valid.
 */
export function applyMcpServer(document: McpDocument, input: McpServerInput): McpDocument {
	if (!input || typeof input !== "object" || typeof input.name !== "string") {
		throw new Error("Invalid MCP server");
	}
	if (input.transport !== "stdio" && input.transport !== "http") {
		throw new Error("Choose a stdio or HTTP MCP server");
	}
	const name = input.name.trim();
	assertName(name);
	const previous = input.previousName?.trim();
	const servers = { ...serversOf(document.raw) };
	const current = previous ? servers[previous] : servers[name];
	if (previous && !isRecord(current)) throw new Error(`Unknown MCP server: ${previous}`);
	if (
		previous &&
		previous !== name &&
		Object.keys(servers).some((key) => key !== previous && sameServerName(key, name))
	) {
		throw new Error(`An MCP server named "${name}" already exists`);
	}
	if (!previous && Object.keys(servers).some((key) => sameServerName(key, name))) {
		throw new Error(`An MCP server named "${name}" already exists`);
	}

	const entry: RawEntry = isRecord(current) ? { ...current } : {};
	for (const key of ["command", "args", "env", "cwd", "url", "headers", "type"]) delete entry[key];

	if (input.enabled !== undefined) {
		if (input.enabled) delete entry.enabled;
		else entry.enabled = false;
	}

	if (input.exposure !== undefined) {
		const exposure = exposureOf(input.exposure);
		if (!exposure) throw new Error("Unknown MCP exposure mode");
		// `codemode` is pi's default, so omitting it keeps the file readable.
		if (exposure === "codemode") delete entry.exposure;
		else entry.exposure = exposure;
	}

	if (input.toolExposure !== undefined) {
		const toolExposure = cleanToolExposure(input.toolExposure);
		if (!toolExposure) throw new Error("Invalid MCP tool exposure");
		if (Object.keys(toolExposure).length) entry.toolExposure = toolExposure;
		else delete entry.toolExposure;
	}

	if (input.transport === "stdio") {
		// OAuth belongs to HTTP servers; keeping it on a stdio entry would look
		// configured while pi never reads it.
		delete entry.oauth;
		const command = cleanText(input.command);
		if (!command) throw new Error("Enter the command that starts an MCP server");
		entry.command = command;
		const args = cleanArgs(input.args);
		if (args.length) entry.args = args;
		const env = cleanMap(input.env);
		if (Object.keys(env).length) entry.env = env;
		const cwd = cleanText(input.cwd);
		if (cwd) entry.cwd = cwd;
	} else {
		const url = cleanText(input.url);
		if (!url || !/^https?:\/\//i.test(url)) throw new Error("Enter an http:// or https:// URL for an MCP server");
		entry.url = url;
		const headers = cleanMap(input.headers);
		if (Object.keys(headers).length) entry.headers = headers;
	}

	const description = cleanText(input.description);
	if (description) entry.description = description;
	else delete entry.description;

	if (previous && previous !== name) delete servers[previous];
	servers[name] = entry;
	return { ...document, exists: true, raw: { ...document.raw, mcpServers: servers } };
}

/** Removes an entry; the file itself stays so pi keeps reading an empty list. */
export function removeMcpServer(document: McpDocument, name: string): McpDocument {
	const servers = { ...serversOf(document.raw) };
	if (!(name in servers)) throw new Error(`Unknown MCP server: ${name}`);
	delete servers[name];
	return { ...document, exists: true, raw: { ...document.raw, mcpServers: servers } };
}

/** Enables or disables an entry without touching its connection fields. */
export function setMcpServerEnabled(document: McpDocument, name: string, enabled: boolean): McpDocument {
	const servers = { ...serversOf(document.raw) };
	const current = servers[name];
	if (!isRecord(current)) throw new Error(`Unknown MCP server: ${name}`);
	const entry = { ...current };
	if (enabled) delete entry.enabled;
	else entry.enabled = false;
	servers[name] = entry;
	return { ...document, exists: true, raw: { ...document.raw, mcpServers: servers } };
}
