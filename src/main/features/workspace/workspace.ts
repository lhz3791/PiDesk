/**
 * Workspace paths.
 *
 * The switcher browses folders in-app, so the path on screen is the path that
 * opens; a typed path goes through the same checks before pi may spawn in it.
 */
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

import type {
	DirectoryEntry,
	DirectoryListing,
	WorkspaceBrowse,
	WorkspaceCompletion,
	WorkspaceResolution,
} from "@shared/protocol/types";

import { sharedPrefix } from "../../platform/path";

/** How many folders the switcher remembers; more is a list nobody scrolls. */
const RECENT_WORKSPACE_LIMIT = 8;

/** Subfolders listed at once; a directory with thousands is unusable anyway. */
const MAX_LISTED_FOLDERS = 200;

/**
 * Turns a typed path into an absolute folder, expanding a leading `~`.
 *
 * Relative input resolves against the open workspace rather than the app bundle,
 * so it lands where the user is looking.
 */
export function resolveWorkspacePath(input: string, base: string): WorkspaceResolution {
	const trimmed = input.trim();
	if (!trimmed) return { ok: false, reason: "missing" };
	const cwd = resolve(base, expandHome(trimmed));
	try {
		if (!statSync(cwd).isDirectory()) return { ok: false, reason: "not-directory" };
	} catch {
		return { ok: false, reason: "missing" };
	}
	return { ok: true, cwd };
}

/** `~`, `~/x`, and `~\x` are the home spellings a typed path needs. */
function expandHome(input: string): string {
	return input === "~" || input.startsWith("~/") || input.startsWith("~\\") ? join(homedir(), input.slice(1)) : input;
}

/**
 * The folder the next launch opens.
 *
 * The view's folder (`activeWorkspace`) is where the user was looking, while
 * `lastCwd` only catches up once that folder's pi boot finished, so a switch to
 * a session that was still loading left the launch behind. `exists` decides
 * because a folder removed outside the app must not become the launch folder.
 */
export function launchWorkspacePath(
	settings: { activeWorkspace?: string; lastCwd?: string },
	exists: (path: string) => boolean,
): string | undefined {
	for (const candidate of [settings.activeWorkspace, settings.lastCwd]) {
		if (candidate && exists(candidate)) return candidate;
	}
	return undefined;
}

/**
 * Newest first, deduplicated: opening a folder again must move it to the top
 * instead of adding a second row for the same path.
 */
export function mergeRecentWorkspaces(
	current: readonly string[],
	cwd: string,
	limit = RECENT_WORKSPACE_LIMIT,
): string[] {
	return [cwd, ...current.filter((entry) => entry !== cwd)].slice(0, limit);
}

/**
 * Drops a folder from the shortcut list. The entry comes from that list, so the
 * match is exact; opening the folder again remembers it anew, which is what a
 * recent list means.
 */
export function forgetRecentWorkspace(current: readonly string[], path: string): string[] {
	return current.filter((entry) => entry !== path);
}

/**
 * Subfolders of `cwd` for the switcher's file browser.
 *
 * Hidden folders are skipped like a file manager would skip them: the path field
 * still accepts them, but they should not crowd out projects. A folder that owns
 * nothing else keeps them, because a login whose home holds only dot-folders
 * would otherwise look empty and leave the switcher with nothing to click.
 * `null` means the path is not a readable directory.
 */
export function listWorkspaceFolders(cwd: string): DirectoryListing | null {
	let dirents;
	try {
		dirents = readdirSync(cwd, { withFileTypes: true });
	} catch {
		return null;
	}

	const visible: DirectoryEntry[] = [];
	const hidden: DirectoryEntry[] = [];
	for (const dirent of dirents) {
		const path = join(cwd, dirent.name);
		if (!isDirectory(dirent, path)) continue;
		(dirent.name.startsWith(".") ? hidden : visible).push({ name: dirent.name, path });
	}

	// Case-insensitive like the file managers users compare this to.
	const folders = visible.length > 0 ? visible : hidden;
	folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
	const up = dirname(cwd);

	return {
		cwd,
		parent: up === cwd ? null : up,
		folders: folders.slice(0, MAX_LISTED_FOLDERS),
		truncated: folders.length > MAX_LISTED_FOLDERS,
	};
}

/** Only symlinks need `statSync`; regular files already know they are not folders. */
function isDirectory(dirent: { isDirectory(): boolean; isSymbolicLink(): boolean }, path: string): boolean {
	if (dirent.isDirectory()) return true;
	if (!dirent.isSymbolicLink()) return false;
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/**
 * What the switcher shows for the typed path: its subfolders when it is a folder
 * already, otherwise the folders that would complete the last segment.
 */
export function browseWorkspace(input: string, base: string): WorkspaceBrowse {
	const resolved = resolveWorkspacePath(input, base);
	return {
		listing: resolved.ok ? listWorkspaceFolders(resolved.cwd) : null,
		completion: completeWorkspacePath(input, base),
	};
}

/**
 * Folders whose name extends the last typed segment, plus the single insertion a
 * Tab press makes: the spelling every candidate shares, or the whole name (with
 * its separator) when just one is left.
 */
export function completeWorkspacePath(input: string, base: string): WorkspaceCompletion {
	const trimmed = input.trim();
	const expanded = expandHome(trimmed);
	// A trailing separator, or an empty field, asks for what lives inside the
	// folder; anything else completes the name being typed against its parent.
	const inside = expanded === "" || /[/\\]$/.test(expanded);
	const directory = resolve(base, inside ? expanded || "." : dirname(expanded));
	const prefix = inside ? "" : basename(expanded);
	const completion: WorkspaceCompletion = { prefix, common: "", matches: [] };

	let dirents;
	try {
		dirents = readdirSync(directory, { withFileTypes: true });
	} catch {
		return completion;
	}

	const wanted = prefix.toLowerCase();
	for (const dirent of dirents) {
		// Hidden folders only once the typed name starts with a dot, as in a shell:
		// otherwise `.git` and friends would drown the projects being looked for.
		if (dirent.name.startsWith(".") && !prefix.startsWith(".")) continue;
		if (!dirent.name.toLowerCase().startsWith(wanted)) continue;
		const path = join(directory, dirent.name);
		if (!isDirectory(dirent, path)) continue;
		completion.matches.push(path);
		if (completion.matches.length >= MAX_LISTED_FOLDERS) break;
	}
	completion.matches.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));

	if (completion.matches.length === 0 || prefix === "") return completion;
	const shared = sharedPrefix(completion.matches.map((path) => basename(path)));
	completion.common = completion.matches.length === 1 ? join(directory, shared) + sep : join(directory, shared);
	return completion;
}
