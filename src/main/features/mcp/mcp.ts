/**
 * User-level MCP servers for the local pi agent.
 *
 * pi reads `mcp.json` from its agent data directory. Using the shared parser
 * ensures an entry edited here is exactly what pi will read.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { McpConfig, McpServerInput } from "@shared/protocol/types";

import { piAgentDir } from "../../platform/pi-dir";
import {
	MCP_FILE,
	applyMcpServer,
	parseMcpDocument,
	removeMcpServer,
	serializeMcpDocument,
	setMcpServerEnabled as applyEnabled,
	summarizeMcpDocument,
	type McpDocument,
} from "./config";

/** The local agent's file, in the directory pi itself reads. */
export function localMcpPath(): string {
	return join(piAgentDir(), MCP_FILE);
}

function readDocument(): McpDocument {
	const path = localMcpPath();
	if (!existsSync(path)) return { path, exists: false, raw: { mcpServers: {} } };
	return parseMcpDocument(path, readFileSync(path, "utf8"));
}

/** Atomic replace, like the trust store: a torn write would make pi skip every server. */
function writeDocument(document: McpDocument): void {
	mkdirSync(dirname(document.path), { recursive: true });
	const temporary = `${document.path}.${randomUUID()}.tmp`;
	writeFileSync(temporary, serializeMcpDocument(document.raw), { encoding: "utf8", mode: 0o600 });
	renameSync(temporary, document.path);
}

/** Every user-level server of the local agent, including disabled ones. */
export async function listMcpServers(): Promise<McpConfig> {
	return summarizeMcpDocument(readDocument());
}

export async function saveMcpServer(input: McpServerInput): Promise<McpConfig> {
	const document = applyMcpServer(readDocument(), input);
	writeDocument(document);
	return summarizeMcpDocument(document);
}

export async function deleteMcpServer(name: string): Promise<McpConfig> {
	const document = removeMcpServer(readDocument(), name);
	writeDocument(document);
	return summarizeMcpDocument(document);
}

export async function setMcpServerEnabled(name: string, enabled: boolean): Promise<McpConfig> {
	const document = applyEnabled(readDocument(), name, enabled);
	writeDocument(document);
	return summarizeMcpDocument(document);
}
