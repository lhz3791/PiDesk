/**
 * One-click commit for the git panel: the model writes the message, git records
 * the whole worktree, and the branch is pushed when it has a remote.
 *
 * Generation is isolated from the live conversation and must succeed before staging.
 */
import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { promisify } from "node:util";

import { errorMessage } from "@shared/domain/errors";
import type { GitChange, QuickCommitResult } from "@shared/protocol/types";

import { gitToplevel, MAX_BUFFER, parseGitStatus, repositoryPath } from "./git";
import {
	buildCommitPrompt,
	formatChangeStatus,
	parseCommitMessage,
	type CommitContext,
	type CommitSample,
} from "./message";
import { summarizeLocal, type CommitTarget } from "./summary";

const exec = promisify(execFile);

/** The bounds the remote flow shares: both hosts write a commit the same way. */
export const GIT_TIMEOUT_MS = 120_000;
export const PUSH_TIMEOUT_MS = 180_000;
export const MAX_SAMPLE_BYTES = 16 * 1024;
export const MAX_UNTRACKED_FILES = 12;

/**
 * git reads its environment, so the GUI's child must not sit on a credential
 * prompt nobody can see: without this, a push against a repository that asks
 * for a password hangs until the timeout.
 */
function gitEnvironment(): NodeJS.ProcessEnv {
	return { ...process.env, GIT_TERMINAL_PROMPT: "0" };
}

async function runGit(
	root: string,
	args: string[],
	timeout = GIT_TIMEOUT_MS,
): Promise<{ stdout: string; stderr: string }> {
	return exec("git", args, {
		cwd: root,
		env: gitEnvironment(),
		maxBuffer: MAX_BUFFER,
		timeout,
	});
}

type Collected = { kind: "ok"; context: CommitContext } | { kind: "noChanges" } | { kind: "conflicted" };

/**
 * Reads the worktree once, in the few shapes the model needs: the status list,
 * one whole diff, the repository's recent subjects and the new files git has no
 * diff for. Untracked files are sampled rather than read whole because a run
 * may leave behind a generated artefact larger than the prompt itself.
 */
async function collectLocalContext(root: string): Promise<Collected> {
	const status = await runGit(root, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-b"]);
	const { changes } = parseGitStatus(status.stdout);
	if (changes.length === 0) return { kind: "noChanges" };
	if (changes.some((change) => change.status === "conflicted")) return { kind: "conflicted" };

	const [diff, recent, untracked] = await Promise.all([
		workingDiff(root),
		recentSubjects(root),
		readUntracked(root, changes),
	]);
	return {
		kind: "ok",
		context: { status: formatChangeStatus(changes), diff, recent, untracked },
	};
}

/** Diff against HEAD; a repository without commits compares against its index. */
async function workingDiff(root: string): Promise<string> {
	try {
		const { stdout } = await runGit(root, ["diff", "HEAD", "--no-color", "--no-ext-diff"]);
		return stdout;
	} catch {
		const { stdout } = await runGit(root, ["diff", "--cached", "--no-color", "--no-ext-diff"]);
		return stdout;
	}
}

async function recentSubjects(root: string): Promise<string[]> {
	try {
		const { stdout } = await runGit(root, ["log", "-8", "--format=%s"]);
		return stdout.split("\n");
	} catch {
		// An unborn repository has no log; the prompt then falls back to English.
		return [];
	}
}

async function readUntracked(root: string, changes: GitChange[]): Promise<CommitSample[]> {
	const untracked = changes.filter((change) => change.status === "untracked").slice(0, MAX_UNTRACKED_FILES);
	return Promise.all(untracked.map((change) => readSample(root, change.path)));
}

async function readSample(root: string, path: string): Promise<CommitSample> {
	const file = repositoryPath(root, path);
	if (!file) return { path, text: "", truncated: false };
	try {
		const info = await stat(file);
		if (!info.isFile() || info.size === 0) return { path, text: "", truncated: false };
		const size = Math.min(info.size, MAX_SAMPLE_BYTES);
		const handle = await open(file, "r");
		try {
			const buffer = Buffer.alloc(size);
			await handle.read(buffer, 0, size, 0);
			// Git's own binary test: a NUL byte means the file has no useful text to
			// show, and the model only needs to know the path.
			if (buffer.includes(0)) return { path, text: "(binary file)", truncated: false };
			return { path, text: buffer.toString("utf8"), truncated: info.size > size };
		} finally {
			await handle.close();
		}
	} catch {
		return { path, text: "", truncated: false };
	}
}

async function commitAll(root: string, message: string): Promise<void> {
	// `add -A` is the button's promise: every change in the tree goes into the
	// commit, including files the run just created. Conflicted trees were turned
	// away before this point, so no unmerged entry is marked resolved by accident.
	await runGit(root, ["add", "-A"]);
	await runGit(root, ["commit", "-m", message]);
}

async function pushBranch(
	root: string,
): Promise<{ kind: "pushed" } | { kind: "skipped" } | { kind: "failed"; error: string }> {
	const remotes = (await runGit(root, ["remote"])).stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	if (remotes.length === 0) return { kind: "skipped" };

	let branch: string;
	try {
		branch = (await runGit(root, ["symbolic-ref", "--short", "HEAD"])).stdout.trim();
	} catch {
		return { kind: "failed", error: "HEAD is detached; push the branch by hand" };
	}
	if (!branch) return { kind: "failed", error: "HEAD is detached; push the branch by hand" };

	let hasUpstream = true;
	try {
		await runGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
	} catch {
		hasUpstream = false;
	}
	const remote = remotes.includes("origin") ? "origin" : remotes[0]!;
	const args = hasUpstream ? ["push"] : ["push", "-u", remote, branch];
	try {
		await runGit(root, args, PUSH_TIMEOUT_MS);
		return { kind: "pushed" };
	} catch (error) {
		return { kind: "failed", error: gitFailure(error) };
	}
}

function gitFailure(error: unknown): string {
	const failure = error as { stderr?: string; stdout?: string };
	return failure.stderr?.trim() || failure.stdout?.trim() || errorMessage(error);
}

/** The git panel's commit: summarize, commit everything, then push when possible. */
export async function runQuickCommitLocal(cwd: string, target: CommitTarget): Promise<QuickCommitResult> {
	const root = await gitToplevel(cwd);
	if (!root) return { ok: false, reason: "notARepository" };

	let collected: Collected;
	try {
		collected = await collectLocalContext(root);
	} catch (error) {
		return { ok: false, reason: "summaryFailed", error: gitFailure(error) };
	}
	if (collected.kind !== "ok") return { ok: false, reason: collected.kind };

	let message: string | undefined;
	try {
		message = parseCommitMessage(await summarizeLocal(target, cwd, buildCommitPrompt(collected.context)));
	} catch (error) {
		return { ok: false, reason: "summaryFailed", error: errorMessage(error) };
	}
	if (!message) {
		return { ok: false, reason: "summaryFailed", error: "The model returned an empty commit message" };
	}

	try {
		await commitAll(root, message);
	} catch (error) {
		return { ok: false, reason: "commitFailed", error: gitFailure(error) };
	}
	return { ok: true, message, push: await pushBranch(root) };
}
