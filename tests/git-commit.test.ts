/**
 * The prompt and the answer of the one-click commit, plus the git side against
 * a scratch repository. The model is replaced by a tiny Node script so the
 * test exercises the real spawn, prompt-on-stdin and `git commit` path without
 * an API key or a network round trip.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import type { GitChange } from "../src/shared/protocol/types";
import { runQuickCommitLocal, type CommitTarget } from "../src/main/features/git";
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
	function fakeRuntime(): CommitTarget {
		const dir = mkdtempSync(join(tmpdir(), "pidesk-commit-cli-"));
		const script = join(dir, "fake-pi.js");
		writeFileSync(
			script,
			[
				"const assert = require('node:assert');",
				"for (const flag of ['--no-session','--no-tools','--no-mcp','--provider','mock','--model','selected']) assert(process.argv.includes(flag));",
				"process.stdin.resume();",
				"process.stdin.on('end', () => {",
				"  process.stdout.write('feat: add greeting\\n\\nIntroduce the new greeting file.\\n');",
				"});",
			].join("\n"),
		);
		return {
			harness: "pi",
			runtime: { cliPath: script, source: "setting", nodePath: process.execPath },
			model: { provider: "mock", id: "selected" },
		};
	}

	function fakeCli(harness: "opencode" | "codex", events: unknown[]): CommitTarget {
		const executable = join(mkdtempSync(join(tmpdir(), "pidesk-commit-cli-")), harness);
		writeFileSync(
			executable,
			`#!/usr/bin/env node
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
const prompt = require('node:fs').readFileSync(0,'utf8');
assert(prompt.includes('+new line'));
assert(!args.join(' ').includes('new line'));
if (${JSON.stringify(harness)} === "codex") {
    for (const arg of ['exec','--ephemeral','--json','read-only','--model','chosen/model','model_provider="team"']) assert(args.includes(arg));
    assert.equal(args.at(-1),'-');
} else {
    for (const arg of ['run','--standalone','--format','json','--model','team/chosen/model']) assert(args.includes(arg));
    assert.equal(process.env.OPENCODE_DB, ':memory:');
    assert.equal(JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).permission['*'], 'deny');
}
for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));
`,
			{ mode: 0o700 },
		);
		const model = { provider: "team", id: "chosen/model" };
		return harness === "codex"
			? { harness, model, runtime: { executable, protocol: "codex-app-server" } }
			: { harness, model, runtime: { executable, protocol: "acp" } };
	}

	const codexText = { type: "item.completed", item: { type: "agent_message", text: "fix: add a line" } };
	const openCodeText = { type: "text", part: { text: "fix: add a line" } };
	it.skipIf(process.platform === "win32").each(["opencode", "codex"] as const)(
		"uses the selected %s model and only its final answer",
		async (harness) => {
			const root = await initRepo();
			writeFileSync(join(root, "a.txt"), "one\nnew line\n");
			const events =
				harness === "codex"
					? [
							{ type: "item.completed", item: { type: "agent_message", text: "Thinking..." } },
							codexText,
							{ type: "turn.completed" },
						]
					: [{ type: "step_start" }, openCodeText, { type: "step_finish", part: { reason: "stop" } }];
			const result = await runQuickCommitLocal(root, fakeCli(harness, events));
			expect(result).toMatchObject({ ok: true, message: "fix: add a line" });
			expect((await exec("git", ["log", "-1", "--format=%s"], { cwd: root })).stdout.trim()).toBe("fix: add a line");
		},
	);

	it.skipIf(process.platform === "win32").each([
		["codex", [codexText, { type: "turn.failed", error: { message: "failed" } }]],
		["opencode", [openCodeText, { type: "error", error: { data: { message: "failed" } } }]],
		["codex", [codexText]],
		["opencode", [openCodeText, { type: "step_finish", part: { reason: "length" } }]],
	] as const)("leaves the index and HEAD untouched after %s failure or truncation", async (harness, events) => {
		const root = await initRepo();
		writeFileSync(join(root, "a.txt"), "one\nnew line\n");
		const result = await runQuickCommitLocal(root, fakeCli(harness, [...events]));
		expect(result).toMatchObject({ ok: false, reason: "summaryFailed" });
		expect((await exec("git", ["status", "--porcelain"], { cwd: root })).stdout).toBe(" M a.txt\n");
		expect((await exec("git", ["log", "-1", "--format=%s"], { cwd: root })).stdout.trim()).toBe("init");
	});

	it.skipIf(process.platform === "win32")(
		"uses Grok Build headless json output and cleans up the ephemeral session",
		async () => {
			const root = await initRepo();
			writeFileSync(join(root, "a.txt"), "one\nnew line\n");
			const dir = mkdtempSync(join(tmpdir(), "pidesk-commit-grok-"));
			const log = join(dir, "calls.log");
			const executable = join(dir, "grok");
			writeFileSync(
				executable,
				`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'sessions' && args[1] === 'delete') {
	process.exit(0);
}
const prompt = fs.readFileSync(0, 'utf8');
if (!prompt.includes('+new line')) process.exit(2);
console.log(JSON.stringify({
	type: 'result',
	is_error: false,
	stopReason: 'end_turn',
	result: 'fix: update a.txt via grok',
	sessionId: 'ses-grok-ephemeral-1'
}));
`,
				{ mode: 0o700 },
			);
			const result = await runQuickCommitLocal(root, {
				harness: "grok",
				model: { provider: "grok", id: "grok-4.7" },
				runtime: { executable, protocol: "acp" },
			});
			expect(result).toMatchObject({ ok: true, message: "fix: update a.txt via grok" });
			expect((await exec("git", ["log", "-1", "--format=%s"], { cwd: root })).stdout.trim()).toBe(
				"fix: update a.txt via grok",
			);
			const calls = readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as string[]);
			expect(calls[0]).toEqual([
				"-p",
				"--output-format",
				"json",
				"--no-memory",
				"--no-plan",
				"--no-subagents",
				"--model",
				"grok-4.7",
			]);
			expect(calls[1]).toEqual(["sessions", "delete", "ses-grok-ephemeral-1"]);
		},
	);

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
