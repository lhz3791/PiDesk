/**
 * User-level MCP servers for the local pi agent.
 *
 * pi reads `mcp.json` from its agent data directory. Using the shared parser
 * ensures an entry edited here is exactly what pi will read.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { HarnessId } from "@shared/domain/harness";
import type { McpConfig, McpServerInput } from "@shared/protocol/types";

import { writeFileAtomic } from "../../platform/atomic-write";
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
import { deleteCodexMcp, listCodexMcp, saveCodexMcp, setCodexMcpEnabled } from "./codex";
import { deleteGrokMcp, listGrokMcp, saveGrokMcp, setGrokMcpEnabled } from "./grok";
import { deleteOpenCodeMcp, listOpenCodeMcp, saveOpenCodeMcp, setOpenCodeMcpEnabled } from "./opencode";

/** The local agent's file, in the directory pi itself reads. */
export function localMcpPath(): string {
	return join(piAgentDir(), MCP_FILE);
}

function mcpJsonPathFor(harness: HarnessId): string | undefined {
	if (harness === "pi") return localMcpPath();
	return undefined;
}

function readDocument(path: string): McpDocument {
	if (!existsSync(path)) return { path, exists: false, raw: { mcpServers: {} } };
	return parseMcpDocument(path, readFileSync(path, "utf8"));
}

/** Atomic replace, like the trust store: a torn write would make pi skip every server. */
function writeDocument(document: McpDocument): void {
	writeFileAtomic(document.path, serializeMcpDocument(document.raw), 0o600);
}

/** Every user-level server of the selected harness, including disabled ones. */
export async function listMcpServers(harness: HarnessId = "pi"): Promise<McpConfig> {
	if (harness === "opencode") return listOpenCodeMcp();
	if (harness === "codex") return listCodexMcp();
	if (harness === "grok") return listGrokMcp();
	const path = mcpJsonPathFor(harness);
	if (!path) throw new Error(`MCP listing is not supported for ${harness}`);
	return summarizeMcpDocument(readDocument(path));
}

export async function saveMcpServer(input: McpServerInput, harness: HarnessId = "pi"): Promise<McpConfig> {
	if (harness === "opencode") return saveOpenCodeMcp(input);
	if (harness === "codex") return saveCodexMcp(input);
	if (harness === "grok") return saveGrokMcp(input);
	const path = mcpJsonPathFor(harness);
	if (!path) throw new Error(`MCP editing is not supported for ${harness} yet`);
	const document = applyMcpServer(readDocument(path), input);
	writeDocument(document);
	return summarizeMcpDocument(document);
}

export async function deleteMcpServer(name: string, harness: HarnessId = "pi"): Promise<McpConfig> {
	if (harness === "opencode") return deleteOpenCodeMcp(name);
	if (harness === "codex") return deleteCodexMcp(name);
	if (harness === "grok") return deleteGrokMcp(name);
	const path = mcpJsonPathFor(harness);
	if (!path) throw new Error(`MCP editing is not supported for ${harness} yet`);
	const document = removeMcpServer(readDocument(path), name);
	writeDocument(document);
	return summarizeMcpDocument(document);
}

export async function setMcpServerEnabled(
	name: string,
	enabled: boolean,
	harness: HarnessId = "pi",
): Promise<McpConfig> {
	if (harness === "opencode") return setOpenCodeMcpEnabled(name, enabled);
	if (harness === "codex") return setCodexMcpEnabled(name, enabled);
	if (harness === "grok") return setGrokMcpEnabled(name, enabled);
	const path = mcpJsonPathFor(harness);
	if (!path) throw new Error(`MCP editing is not supported for ${harness} yet`);
	const document = applyEnabled(readDocument(path), name, enabled);
	writeDocument(document);
	return summarizeMcpDocument(document);
}
