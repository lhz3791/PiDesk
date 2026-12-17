/**
 * The open workspace registry and recent folder list for the helper.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";

import { launchWorkspacePath, WorkspaceRegistry } from "../features/workspace";
import { appState } from "./state";
import { readSettings, writeSettings, type StoredSettings } from "./settings-store";

/**
 * The folder the view was on, not merely the last one whose boot finished: a
 * switch to a session pi was still loading when the app quit is where the user
 * expects the next launch to land.
 */
export function initialCwd(): string {
	const stored = launchWorkspacePath(readSettings(), existsSync);
	if (stored) return stored;
	return homedir();
}

function openWorkspacePaths(): string[] {
	const stored = readSettings().openWorkspaces?.filter((cwd) => cwd && existsSync(cwd)) ?? [];
	const current = initialCwd();
	if (stored.length === 0) return [current];
	return stored.includes(current) ? stored : [current, ...stored];
}

/** Creates the registry from the stored folders once the profile path is ready. */
export function initWorkspaces(): void {
	appState.workspaces = new WorkspaceRegistry(openWorkspacePaths());
	appState.workspaces.setActive(readSettings().activeWorkspace ?? initialCwd());
}

/** Writes the open folders after an add or remove, so a restart restores them. */
export function persistWorkspaceList(patch: Partial<StoredSettings> = {}): void {
	const active = appState.workspaces.active();
	writeSettings({
		...patch,
		openWorkspaces: appState.workspaces.list().map((entry) => entry.cwd),
		...(active ? { activeWorkspace: active.key } : {}),
	});
}

/** Switcher targets: the remembered folders that still exist, newest first. */
export function recentWorkspaces(): string[] {
	const seen = new Set<string>();
	for (const cwd of readSettings().recentCwds ?? []) {
		if (cwd && existsSync(cwd)) seen.add(cwd);
	}
	return [...seen];
}
