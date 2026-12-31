import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { KernelId } from "@shared/protocol/types";
import { codexConfigPath } from "./codex-toml";
import { grokConfigPath } from "./grok-config";
import { opencodeConfigPath } from "./opencode-config";
import { piAgentDir } from "./pi-dir";

/** Resolve the profile folder without requiring or creating any particular config file. */
export function kernelConfigDir(id: KernelId): string | undefined {
	const path = profilePath(id);
	if (!isAbsolute(path) || path.startsWith("\\\\") || path.startsWith("//")) return undefined;
	return id === "pi" ? path : dirname(path);
}

function profilePath(id: KernelId): string {
	switch (id) {
		case "pi": {
			const dir = process.env.PI_CODING_AGENT_DIR || piAgentDir();
			return dir === "~" || dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir;
		}
		case "opencode":
			return opencodeConfigPath();
		case "codex":
			return codexConfigPath();
		case "grok":
			return grokConfigPath();
	}
}
