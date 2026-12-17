/**
 * The prompt and the answer of the one-click commit, plus the git side against
 * a scratch repository. The model is replaced by a tiny Node script so the
 * test exercises the real spawn, prompt-on-stdin and `git commit` path without
 * an API key or a network round trip.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import type { GitChange, PiRuntimeInfo } from "../src/shared/protocol/types";
import { runQuickCommitLocal } from "../src/main/features/git/commit";
import { buildCommitPrompt, formatChangeStatus, parseCommitMessage } from "../src/main/features/git/message";

const exec = promisify(execFile);

const hasGit = await new Promise<boolean>((resolve) => {
	exec("git", ["--version"]).then(
		() => resolve(true),
		() => resolve(false),
	);
});

const change = (path: string, overrides: Partial<GitChange> = {}): GitChange => ({
	path,
	staged: false,
	unstaged: true,
	status: "modified",
	...overrides,
});

describe("parseCommitMessage", () => {
	it("keeps a subject and body as written", () => {
		expect(parseCommitMessage("feat: add git commit button\n\nExplain why it exists.")).toBe(
			"feat: add git commit button\n\nExplain why it exists.",
		);
	});

	it("removes fences and the sentence introducing the answer", () => {
		expect(parseCommitMessage("Here is the commit message:\n```text\nfix: keep the tree clean\n```")).toBe(
			"fix: keep the tree clean",
		);
	});

	it("drops a trailing period and trims an overlong subject", () => {
		const long = `feat: ${"word ".repeat(30)}`;
		const parsed = parseCommitMessage(`${long}.`);
		expect(parsed).not.toBeUndefined();
		expect(parsed!.split("\n")[0]!.length).toBeLessThanOrEqual(72);
		expect(parsed!.split("\n")[0]!.endsWith(".")).toBe(false);
	});

	it("treats an empty or commentary-only answer as no message", () => {
		expect(parseCommitMessage("   \n")).toBeUndefined();
		expect(parseCommitMessage("```\n```")).toBeUndefined();
	});
});

describe("formatChangeStatus", () => {
	it("aligns the index and worktree columns like porcelain", () => {
		expect(
			formatChangeStatus([
				change("a.txt", { staged: true, unstaged: false }),
				change("b.txt", { staged: false, unstaged: true }),
				change("c.txt", { staged: true, unstaged: true }),
				change("new.txt", { status: "untracked" }),
			]),
		).toBe(["M  a.txt", " M b.txt", "MM c.txt", " ?? new.txt"].join("\n"));
	});

	it("names both sides of a rename", () => {
		expect(formatChangeStatus([change("new.txt", { status: "renamed", oldPath: "old.txt" })])).toBe(
			" R old.txt -> new.txt",
		);
	});
});

describe("buildCommitPrompt", () => {
	it("carries the status, diff, recent subjects and new files", () => {
		const prompt = buildCommitPrompt({
			status: " M a.txt",
			diff: "diff --git a/a.txt b/a.txt\n+two",
			recent: ["feat: one", "fix: two"],
			untracked: [{ path: "new.txt", text: "hello", truncated: false }],
		});

		expect(prompt).toContain("imperative mood");
		expect(prompt).toContain("Recent commit subjects:\n- feat: one\n- fix: two");
		expect(prompt).toContain("Status:\n M a.txt");
		expect(prompt).toContain("Diff:\ndiff --git a/a.txt b/a.txt");
		expect(prompt).toContain("New files:\n--- new.txt\nhello");
	});

	it("marks a large snapshot as truncated instead of sending all of it", () => {
		const prompt = buildCommitPrompt({
			status: " M a.txt",
			diff: "x".repeat(50_000),
			recent: [],
			untracked: [{ path: "new.txt", text: "y".repeat(9_000), truncated: false }],
		});

		expect(prompt.length).toBeLessThan(60_000);
		expect(prompt).toContain("[... truncated]");
		expect(prompt).toContain("New files:\n--- new.txt (truncated)");
	});
});

describe.skipIf(!hasGit)("quick commit against a real repository", () => {
	async function initRepo(): Promise<string> {
		const root = mkdtempSync(join(tmpdir(), "pidesk-commit-"));
		const run = (...args: string[]) => exec("git", args, { cwd: root });
		await run("init");
		await run("symbolic-ref", "HEAD", "refs/heads/main");
		await run("config", "user.email", "test@example.com");
		await run("config", "user.name", "Test");
		await run("config", "commit.gpgsign", "false");
		writeFileSync(join(root, "a.txt"), "one\n");
		await run("add", ".");
		await run("commit", "-m", "init");
		return root;
	}

	/** A stand-in for `pi --print`: reads the snapshot, writes a commit message. */
	function fakeRuntime(): PiRuntimeInfo {
		const dir = mkdtempSync(join(tmpdir(), "pidesk-commit-cli-"));
		const script = join(dir, "fake-pi.js");
		writeFileSync(
			script,
			[
				"process.stdin.resume();",
				"process.stdin.on('end', () => {",
				"  process.stdout.write('feat: add greeting\\n\\nIntroduce the new greeting file.\\n');",
				"});",
			].join("\n"),
		);
		return { cliPath: script, source: "setting", nodePath: process.execPath };
	}

	it("summarizes, commits every change and reports a missing remote", async () => {
		const root = await initRepo();
		writeFileSync(join(root, "a.txt"), "one\ntwo\n");
		writeFileSync(join(root, "new.txt"), "hello\n");

		const result = await runQuickCommitLocal(root, fakeRuntime());

		expect(result).toEqual({
			ok: true,
			message: "feat: add greeting\n\nIntroduce the new greeting file.",
			push: { kind: "skipped" },
		});
		const subject = await exec("git", ["log", "-1", "--format=%s"], { cwd: root });
		expect(subject.stdout.trim()).toBe("feat: add greeting");
		const files = await exec("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: root });
		expect(files.stdout).toContain("new.txt");
		expect(files.stdout).toContain("a.txt");
	});

	it("pushes the commit when the branch has an upstream", async () => {
		const root = await initRepo();
		const bare = mkdtempSync(join(tmpdir(), "pidesk-commit-remote-"));
		await exec("git", ["init", "--bare", bare]);
		const run = (...args: string[]) => exec("git", args, { cwd: root });
		await run("remote", "add", "origin", bare);
		await run("push", "-u", "origin", "main");
		writeFileSync(join(root, "a.txt"), "one\ntwo\n");

		const result = await runQuickCommitLocal(root, fakeRuntime());

		expect(result.ok).toBe(true);
		if (result.ok) expect(result.push).toEqual({ kind: "pushed" });
		// A bare repository starts on master, while the test pushed main; point its
		// HEAD at the branch the commit landed on before reading the log.
		await exec("git", ["--git-dir", bare, "symbolic-ref", "HEAD", "refs/heads/main"]);
		const subject = await exec("git", ["log", "-1", "--format=%s"], { cwd: bare });
		expect(subject.stdout.trim()).toBe("feat: add greeting");
	});

	it("does not start the model when the tree is clean", async () => {
		const root = await initRepo();
		const result = await runQuickCommitLocal(root, fakeRuntime());
		expect(result).toEqual({ ok: false, reason: "noChanges" });
	});

	it("refuses to commit a tree with unmerged paths", async () => {
		const root = await initRepo();
		const run = (...args: string[]) => exec("git", args, { cwd: root });
		await run("checkout", "-b", "other");
		writeFileSync(join(root, "a.txt"), "other\n");
		await run("commit", "-am", "other side");
		await run("checkout", "main");
		writeFileSync(join(root, "a.txt"), "main\n");
		await run("commit", "-am", "main side");
		await run("merge", "other").catch(() => undefined);

		const result = await runQuickCommitLocal(root, fakeRuntime());

		expect(result).toEqual({ ok: false, reason: "conflicted" });
	});
});
