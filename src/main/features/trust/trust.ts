/**
 * Project trust, without a permanent control in the UI.
 *
 * pi gates project-supplied resources (`.pi/settings.json`, extensions, skills,
 * prompts, themes, system prompt files) behind a per-directory trust decision.
 * RPC mode cannot show pi's interactive prompt, so an undecided project simply
 * gets its protected resources skipped.
 *
 * The desktop app asks once, when a project actually has such resources, and then
 * records the answer in pi's own trust store so every later run agrees with it.
 * The store format mirrors `~/.pi/agent/trust.json`: canonical path -> boolean.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { ProjectTrustState } from "@shared/protocol/types";

import { piAgentDir } from "../../platform/pi-dir";

/** Same list pi gates on; a bare `.pi` directory does not require a decision. */
const TRUST_REQUIRING_ENTRIES = [
	"settings.json",
	"mcp.json",
	"extensions",
	"skills",
	"prompts",
	"themes",
	"SYSTEM.md",
	"APPEND_SYSTEM.md",
];

function trustFile(): string {
	return join(piAgentDir(), "trust.json");
}

/** pi compares decisions using canonical paths, so `~` and symlinks must resolve. */
function canonical(cwd: string): string {
	try {
		return realpathSync(cwd);
	} catch {
		return cwd;
	}
}

function readStore(): Record<string, boolean | null> {
	if (!existsSync(trustFile())) return {};
	try {
		const parsed = JSON.parse(readFileSync(trustFile(), "utf8")) as Record<string, unknown>;
		const store: Record<string, boolean | null> = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (value === true || value === false || value === null) store[key] = value;
		}
		return store;
	} catch {
		return {};
	}
}

/**
 * Returns whether this project has resources that a trust decision would gate.
 * Mirrors pi: `.agents/skills` in the directory or an ancestor also counts, except
 * for the user-level `~/.agents/skills`.
 */
export function hasTrustRequiringResources(cwd: string): boolean {
	const home = canonical(homedir());
	let current = canonical(cwd);

	if (TRUST_REQUIRING_ENTRIES.some((entry) => existsSync(join(current, ".pi", entry)))) return true;

	while (true) {
		const skills = join(current, ".agents", "skills");
		if (skills !== join(home, ".agents", "skills") && existsSync(skills)) return true;
		const parent = dirname(current);
		if (parent === current) return false;
		current = parent;
	}
}

/** The saved decision for `cwd`, considering parents the way pi does. */
export function getProjectTrust(cwd: string): boolean | null {
	const store = readStore();
	let current = canonical(cwd);
	while (true) {
		const value = store[current];
		if (value === true || value === false) return value;
		const parent = dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

/** Combined trust status for `cwd`, including whether approval is session-only. */
export function getProjectTrustState(cwd: string): ProjectTrustState {
	const saved = getProjectTrust(cwd);
	const needsDecision = hasTrustRequiringResources(cwd);
	// Only an undecided project is trusted for this run alone; saved true/false must not re-prompt.
	return { cwd, saved, needsDecision, sessionOnly: needsDecision && saved === null };
}

/** Records a decision in pi's trust store. `null` forgets it. */
export function setProjectTrust(cwd: string, decision: boolean | null): void {
	const path = trustFile();
	const store = readStore();
	const key = canonical(cwd);

	if (decision === null) delete store[key];
	else store[key] = decision;

	// Sorted keys and a trailing newline match what pi itself writes.
	const sorted: Record<string, boolean | null> = {};
	for (const name of Object.keys(store).sort()) sorted[name] = store[name]!;

	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
	renameSync(temporary, path);
}
