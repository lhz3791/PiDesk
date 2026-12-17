/**
 * Textarea helpers for the MCP form.
 *
 * Arguments are one per line so an argument containing spaces survives, and
 * `env`/`headers` use `KEY=value` lines instead of a JSON editor. Both formats
 * are lossless for the values pi accepts.
 */
import type { McpExposure, McpServerSummary } from "@shared/protocol/types";

/** The modes pi accepts for a server and for individual tools. */
const MCP_EXPOSURES: readonly McpExposure[] = ["codemode", "deferred", "direct", "hidden"];

/** One argument per line; blank lines are ignored rather than sent as `""`. */
export function parseArgs(text: string): string[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
}

export function formatArgs(args: string[] | undefined): string {
	return (args ?? []).join("\n");
}

/**
 * Parses `KEY=value` lines. Everything after the first `=` belongs to the value,
 * so tokens and header values may contain `=`.
 */
export function parsePairs(text: string): Record<string, string> | null {
	const values: Record<string, string> = {};
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const separator = line.indexOf("=");
		if (separator <= 0) return null;
		const key = line.slice(0, separator).trim();
		if (!key) return null;
		values[key] = line.slice(separator + 1).trim();
	}
	return values;
}

/** The reverse of both parsers above: `KEY=value` lines, one per entry. */
export function formatPairs<T extends string>(values: Record<string, T> | undefined): string {
	return Object.entries(values ?? {})
		.map(([key, value]) => `${key}=${value}`)
		.join("\n");
}

/** `TOOL=mode` lines; the tool key may be an exact name or a `*` pattern. */
export function parseToolExposure(text: string): Record<string, McpExposure> | null {
	const values: Record<string, McpExposure> = {};
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const separator = line.indexOf("=");
		if (separator <= 0) return null;
		const key = line.slice(0, separator).trim();
		const mode = line.slice(separator + 1).trim();
		const exposure = MCP_EXPOSURES.find((value) => value === mode);
		if (!key || !exposure) return null;
		values[key] = exposure;
	}
	return values;
}

/** One line under a server's name: the command or the endpoint it connects to. */
export function describeServer(server: McpServerSummary): string {
	if (server.transport === "http") return server.url ?? "";
	return [server.command, ...(server.args ?? [])].filter(Boolean).join(" ");
}
