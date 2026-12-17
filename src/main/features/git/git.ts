/**
 * Minimal git status and path helpers used by the one-click AI commit flow.
 * Status, diffs, log and branch checkout live natively in the Rust host.
 */
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";

import type { GitChange, GitChangeStatus } from "@shared/protocol/types";

const exec = promisify(execFile);

export const MAX_BUFFER = 16 * 1024 * 1024;

/** The XY pairs git reports as unmerged, straight from `git status` docs. */
const UNMERGED_PAIRS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** Repository toplevel containing `cwd`, or `null` when it is not a worktree. */
export async function gitToplevel(cwd: string): Promise<string | null> {
	try {
		const { stdout } = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, maxBuffer: 1024 * 1024 });
		const root = stdout.trim();
		return root || null;
	} catch {
		return null;
	}
}

/**
 * Parses `git status --porcelain=v1 -z -b`.
 *
 * With `-z` the entries are NUL-terminated and paths are never quoted, so a
 * rename reads as `R  new\0old\0` — the original path is simply the next
 * field, which is why this consumes two fields at once.
 */
export function parseGitStatus(raw: string): { branch?: string; changes: GitChange[] } {
	const fields = raw.split("\0");
	let branch: string | undefined;
	const changes: GitChange[] = [];

	for (let index = 0; index < fields.length; index += 1) {
		const field = fields[index];
		if (!field) continue;
		if (field.startsWith("## ")) {
			branch = parseBranchLine(field);
			continue;
		}
		if (field.length < 4) continue;
		const x = field[0]!;
		const y = field[1]!;
		const path = field.slice(3);
		const oldPath = "RC".includes(x) || "RC".includes(y) ? fields[(index += 1)] : undefined;
		changes.push(describeChange(x, y, path, oldPath || undefined));
	}

	return { branch, changes };
}

/** `## main...origin/main [ahead 1]` → `main`; detached HEAD has no branch. */
function parseBranchLine(line: string): string | undefined {
	const body = line.slice(3);
	const unborn = /^No commits yet on (.+)$/.exec(body)?.[1];
	const name = (unborn ?? body.split(" ")[0])?.split("...")[0];
	return !name || name === "HEAD" ? undefined : name;
}

/** Maps one git status letter to the panel's change statuses. */
function describeCode(code: string): GitChangeStatus {
	switch (code) {
		case "A":
			return "added";
		case "D":
			return "deleted";
		case "R":
		case "C":
			return "renamed";
		default:
			return "modified";
	}
}

function describeChange(x: string, y: string, path: string, oldPath?: string): GitChange {
	if (x === "?" && y === "?") return { path, staged: false, unstaged: true, status: "untracked" };
	const status: GitChangeStatus = UNMERGED_PAIRS.has(x + y) ? "conflicted" : describeCode(x !== " " ? x : y);
	return {
		path,
		...(oldPath ? { oldPath } : {}),
		staged: x !== " " && x !== "?" && x !== "!",
		unstaged: y !== " " && y !== "?" && y !== "!",
		status,
	};
}

/**
 * Absolute path of a repository-relative target, or `null` when it does not sit
 * inside the repository.
 */
export function repositoryPath(root: string, target: string): string | null {
	const resolved = resolve(root, target);
	const lexical = relative(root, resolved);
	if (lexical.startsWith("..") || isAbsolute(lexical) || lexical === "") return null;
	try {
		const realRoot = realpathSync(root);
		const realTarget = realpathSync(resolved);
		const rel = relative(realRoot, realTarget);
		if (rel.startsWith("..") || isAbsolute(rel) || rel === "") return null;
	} catch {
		// A path that vanished between status and this call is handled by git.
	}
	return resolved;
}
