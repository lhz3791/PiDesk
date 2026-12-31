/**
 * The right sidebar's workspace panel (files and Git).
 *
 * The panel refreshes off the store's `gitEpoch`, so the pin here is the
 * contract that matters: every settled run bumps the epoch exactly once —
 * active or background, since both write to the workspace — and a replay of
 * buffered events does not count its runs twice. The tabs' own rendering is
 * asserted through static markup, which reads the store's initial state, so
 * the translated strings below are the default (Chinese) locale's.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BranchChip } from "../src/renderer/src/features/workspace/components/BranchChip";
import { FilesPanel } from "../src/renderer/src/features/workspace/components/FilesPanel";
import { CommitChanges, GitPanel } from "../src/renderer/src/features/workspace/components/GitPanel";
import { Rightbar } from "../src/renderer/src/app/Rightbar";
import { WorkspacePanel } from "../src/renderer/src/features/workspace/components/WorkspacePanel";
import { usePiStore } from "../src/renderer/src/app/store";
import type { AgentEvent, GitChange, GitStatus } from "../src/shared/protocol/types";

const settleActive: AgentEvent = { type: "agent_settled", sessionKey: "k-a", sessionPath: "/a.jsonl" };
const settleBackground: AgentEvent = { type: "agent_settled", sessionKey: "k-b", sessionPath: "/b.jsonl" };

const commitFixture = {
	hash: "1a2b3c4d5e6f",
	shortHash: "1a2b3c4",
	subject: "init",
	author: "Test",
	date: "2024-05-01T10:00:00+08:00",
};

/** The commit's files, unsorted on purpose: the store answers in display order. */
const commitFilesFixture = [
	{ path: "b.ts", staged: false, unstaged: false, status: "added" as const },
	{ path: "a.ts", staged: false, unstaged: false, status: "modified" as const, additions: 2, deletions: 1 },
];

const bridge = {
	notify: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	listSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	listFiles: vi.fn(),
	gitStatus: vi.fn(),
	gitDiff: vi.fn(),
	gitLog: vi.fn(),
	gitShow: vi.fn(),
	gitCommitFiles: vi.fn(),
	previewFile: vi.fn(),
	getProjectTrust: vi.fn(),
	start: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.notify.mockResolvedValue(undefined);
	bridge.listSessions.mockResolvedValue([]);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getMessages.mockResolvedValue([]);
	bridge.getProjectTrust.mockResolvedValue(null);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.gitLog.mockResolvedValue([]);
	bridge.gitCommitFiles.mockResolvedValue([]);
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
	usePiStore.setState({
		cwd: "/w",
		activeSessionKey: "k-a",
		status: "ready",
		session: {
			sessionId: "/a.jsonl",
			sessionFile: "/a.jsonl",
			thinkingLevel: "off",
			isStreaming: false,
			isCompacting: false,
			autoCompactionEnabled: true,
			messageCount: 0,
			pendingMessageCount: 0,
		},
		notices: [],
		gitEpoch: 0,
		gitStatus: null,
		gitCommits: [],
		gitCommitsHasMore: false,
		gitUnavailable: false,
		previewPath: null,
		diffChange: null,
		diffCommit: null,
		commitFiles: null,
		commitFilesFailed: false,
		commitFile: null,
	});
});

describe("gitEpoch", () => {
	it("advances once per settled run, which is when files may have changed", () => {
		expect(usePiStore.getState().gitEpoch).toBe(0);

		usePiStore.getState().handleEvent(settleActive);
		expect(usePiStore.getState().gitEpoch).toBe(1);

		usePiStore.getState().handleEvent(settleActive);
		expect(usePiStore.getState().gitEpoch).toBe(2);
	});

	it("also advances for a background session's settle", () => {
		usePiStore.getState().handleEvent(settleBackground);
		expect(usePiStore.getState().gitEpoch).toBe(1);
	});

	it("does not advance for events that are not a settle", () => {
		usePiStore.getState().handleEvent({ type: "agent_start", sessionKey: "k-a", sessionPath: "/a.jsonl" });
		expect(usePiStore.getState().gitEpoch).toBe(0);
	});
});

describe("inline viewer state", () => {
	const change = { path: "src/a.ts", staged: false, unstaged: true, status: "modified" as const };

	it("opens one viewer at a time and closes it on demand", () => {
		const store = usePiStore.getState();
		store.openPreview("/w/src/a.ts");
		expect(usePiStore.getState().previewPath).toBe("/w/src/a.ts");
		expect(usePiStore.getState().diffChange).toBeNull();

		store.openDiff(change);
		expect(usePiStore.getState().previewPath).toBeNull();
		expect(usePiStore.getState().diffChange?.path).toBe("src/a.ts");

		usePiStore.getState().closeDiff();
		expect(usePiStore.getState().diffChange).toBeNull();
	});

	it("toggles a file and a change on a second click, like the row it came from", () => {
		const store = usePiStore.getState();
		store.openPreview("/w/src/a.ts");
		store.openPreview("/w/src/a.ts");
		expect(usePiStore.getState().previewPath).toBeNull();

		// Another row still opens: the toggle is per path, not "close any viewer".
		store.openPreview("/w/src/b.ts");
		expect(usePiStore.getState().previewPath).toBe("/w/src/b.ts");

		store.openDiff(change);
		store.openDiff(change);
		expect(usePiStore.getState().diffChange).toBeNull();

		store.openDiff({ ...change, path: "src/b.ts" });
		expect(usePiStore.getState().diffChange?.path).toBe("src/b.ts");
	});

	it("gives a commit the column and toggles it like the row it came from", async () => {
		const store = usePiStore.getState();
		store.openDiff(change);

		store.openCommit(commitFixture);
		expect(usePiStore.getState().diffCommit?.hash).toBe(commitFixture.hash);
		expect(usePiStore.getState().diffChange).toBeNull();
		// The commit's list read is in flight; nothing is selected yet.
		expect(usePiStore.getState().commitFiles).toBeNull();

		store.openCommit(commitFixture);
		expect(usePiStore.getState().diffCommit).toBeNull();

		store.openPreview("/w/a.ts");
		store.openCommit(commitFixture);
		expect(usePiStore.getState().previewPath).toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	it("bumps the refresh epoch and closes the viewer on a branch switch", () => {
		usePiStore.setState({ gitEpoch: 7, previewPath: "/w/a.ts", diffCommit: commitFixture });
		usePiStore.getState().branchSwitched();
		const next = usePiStore.getState();
		expect(next.gitEpoch).toBe(8);
		expect(next.previewPath).toBeNull();
		expect(next.diffChange).toBeNull();
		expect(next.diffCommit).toBeNull();
		expect(next.commitFile).toBeNull();
		expect(next.commitFiles).toBeNull();
	});

	it("closes the viewer when the workspace changes, so nothing stale stays open", async () => {
		bridge.start.mockResolvedValue({
			status: "ready",
			sessionKey: "k2",
			sessionPath: "/w2/.pi/s.jsonl",
			cwd: "/w2",
		});
		bridge.getState.mockResolvedValue({
			sessionId: "s2",
			sessionFile: "/w2/.pi/s.jsonl",
			thinkingLevel: "off",
			isStreaming: false,
			isCompacting: false,
			autoCompactionEnabled: true,
			messageCount: 0,
			pendingMessageCount: 0,
		});
		usePiStore.setState({ previewPath: "/w/a.ts", gitStatus: { root: "/w", branch: "master", changes: [] } });

		await usePiStore.getState().start({ cwd: "/w2" });

		expect(usePiStore.getState().cwd).toBe("/w2");
		expect(usePiStore.getState().previewPath).toBeNull();
		// The previous folder's repository is not the one on screen any more.
		expect(usePiStore.getState().gitStatus).toBeNull();
	});
});

describe("commit file browsing", () => {
	it("reads the selected commit's files and opens the first one in display order", async () => {
		bridge.gitCommitFiles.mockResolvedValue(commitFilesFixture);

		usePiStore.getState().openCommit(commitFixture);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(bridge.gitCommitFiles).toHaveBeenCalledWith("/w", commitFixture.hash);
		// The tree sorts before the selection picks: directories first, then names.
		expect(usePiStore.getState().commitFiles?.map((change) => change.path)).toEqual(["a.ts", "b.ts"]);
		expect(usePiStore.getState().commitFile?.path).toBe("a.ts");
		expect(usePiStore.getState().commitFilesFailed).toBe(false);
	});

	it("steps between the commit's files and toggles the row like the tree's own", async () => {
		bridge.gitCommitFiles.mockResolvedValue(commitFilesFixture);
		usePiStore.getState().openCommit(commitFixture);
		await new Promise((resolve) => setTimeout(resolve, 0));

		const b = usePiStore.getState().commitFiles![1]!;
		usePiStore.getState().openCommitFile(b);
		expect(usePiStore.getState().commitFile?.path).toBe("b.ts");
		expect(usePiStore.getState().diffCommit).toEqual(commitFixture);

		// A second click on the same row closes it, like `openDiff`, without closing the commit.
		usePiStore.getState().openCommitFile(b);
		expect(usePiStore.getState().commitFile).toBeNull();
		expect(usePiStore.getState().diffCommit).toEqual(commitFixture);

		usePiStore.getState().openCommitFile(b);
		usePiStore.getState().closeCommitFile();
		expect(usePiStore.getState().commitFile).toBeNull();
	});

	it("hands the tree back to the working changes when the commit is deselected", async () => {
		bridge.gitCommitFiles.mockResolvedValue(commitFilesFixture);
		usePiStore.getState().openCommit(commitFixture);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(usePiStore.getState().commitFile).not.toBeNull();

		usePiStore.getState().closeCommit();
		const next = usePiStore.getState();
		expect(next.diffCommit).toBeNull();
		expect(next.commitFile).toBeNull();
		expect(next.commitFiles).toBeNull();
		expect(next.commitFilesFailed).toBe(false);
	});

	it("reports a failed read as failed, with nothing selected", async () => {
		bridge.gitCommitFiles.mockRejectedValue(new Error("gone"));

		usePiStore.getState().openCommit(commitFixture);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(usePiStore.getState().commitFilesFailed).toBe(true);
		expect(usePiStore.getState().commitFile).toBeNull();
	});

	it("drops an answer a newer selection has already superseded", async () => {
		let answerSlow: (files: typeof commitFilesFixture) => void = () => undefined;
		const slow = new Promise<typeof commitFilesFixture>((resolve) => {
			answerSlow = resolve;
		});
		bridge.gitCommitFiles.mockReturnValueOnce(slow).mockResolvedValueOnce(commitFilesFixture);
		const other = { ...commitFixture, hash: "9f8e7d6c5b4a", shortHash: "9f8e7d6" };

		usePiStore.getState().openCommit(commitFixture);
		usePiStore.getState().openCommit(other);
		await new Promise((resolve) => setTimeout(resolve, 0));
		answerSlow(commitFilesFixture);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(usePiStore.getState().diffCommit?.hash).toBe(other.hash);
		// The stale read never lands, even after it resolves.
		expect(usePiStore.getState().commitFiles?.map((change) => change.path)).toEqual(["a.ts", "b.ts"]);
	});
});

describe("git status", () => {
	it("publishes the repository's changes for the git tab and the diff pane", async () => {
		const status: GitStatus = {
			root: "/w",
			branch: "master",
			changes: [{ path: "a.ts", staged: false, unstaged: true, status: "modified" }],
		};
		bridge.gitStatus.mockResolvedValue(status);

		await usePiStore.getState().refreshGit();

		expect(usePiStore.getState().gitStatus).toEqual(status);
		expect(usePiStore.getState().gitUnavailable).toBe(false);
	});

	it("publishes the recent commits the history list reads, beside the changes", async () => {
		const commits = [
			{ hash: "b2", shortHash: "b2", subject: "second", author: "Test", date: "2024-05-02T10:00:00+08:00" },
			{ hash: "a1", shortHash: "a1", subject: "first", author: "Test", date: "2024-05-01T10:00:00+08:00" },
		];
		bridge.gitStatus.mockResolvedValue({ root: "/w", branch: "master", changes: [] });
		bridge.gitLog.mockResolvedValue(commits);

		await usePiStore.getState().refreshGit();

		expect(usePiStore.getState().gitCommits).toEqual(commits);
		expect(usePiStore.getState().gitCommitsHasMore).toBe(false);
		expect(bridge.gitLog).toHaveBeenCalledWith("/w", { query: "", offset: 0, limit: 51 });
	});

	it("pages commit history past 50 commits and preserves loaded pages on same-HEAD refresh", async () => {
		const makeCommit = (index: number) => ({
			hash: `hash-${index}`,
			shortHash: `h${index}`,
			subject: `commit ${index}`,
			author: "Test",
			date: "2024-05-01T10:00:00+08:00",
		});
		const page1 = Array.from({ length: 51 }, (_, index) => makeCommit(index));
		const page2 = [makeCommit(49), makeCommit(50), makeCommit(51)];
		bridge.gitStatus.mockResolvedValue({ root: "/w", branch: "main", changes: [] });
		bridge.gitLog.mockResolvedValueOnce(page1);

		await usePiStore.getState().refreshGit();
		expect(usePiStore.getState().gitCommits).toHaveLength(50);
		expect(usePiStore.getState().gitCommitsHasMore).toBe(true);

		bridge.gitLog.mockResolvedValueOnce(page2);
		const ok = await usePiStore.getState().loadMoreCommits();
		expect(ok).toBe(true);
		expect(bridge.gitLog).toHaveBeenLastCalledWith("/w", { query: "", offset: 50, limit: 51 });
		expect(usePiStore.getState().gitCommits).toHaveLength(52);
		expect(usePiStore.getState().gitCommits[50]?.hash).toBe("hash-50");
		expect(usePiStore.getState().gitCommitsHasMore).toBe(false);

		bridge.gitLog.mockResolvedValueOnce(page1);
		await usePiStore.getState().refreshGit();
		expect(usePiStore.getState().gitCommits).toHaveLength(52);
	});

	it("shows changes before a slow history read and ignores it after switching workspaces", async () => {
		const status: GitStatus = { root: "/w", branch: "main", changes: [] };
		let finish = () => {};
		bridge.gitStatus.mockResolvedValue(status);
		bridge.gitLog.mockReturnValue(
			new Promise((resolve) => {
				finish = () => resolve([commitFixture]);
			}),
		);
		const pending = usePiStore.getState().refreshGit();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(usePiStore.getState().gitStatus).toEqual(status);
		expect(usePiStore.getState().gitCommits).toEqual([]);
		usePiStore.setState({ cwd: "/other" });
		finish();
		await pending;
		expect(usePiStore.getState().gitCommits).toEqual([]);
	});

	it("keeps the change list when the history read fails", async () => {
		const status: GitStatus = { root: "/w", branch: "master", changes: [] };
		bridge.gitStatus.mockResolvedValue(status);
		bridge.gitLog.mockRejectedValue(new Error("no git"));

		await usePiStore.getState().refreshGit();

		expect(usePiStore.getState().gitStatus).toEqual(status);
		expect(usePiStore.getState().gitCommits).toEqual([]);
	});

	it("reports a missing repository and a failed read as unavailable", async () => {
		bridge.gitStatus.mockResolvedValueOnce(null);
		await usePiStore.getState().refreshGit();
		expect(usePiStore.getState().gitUnavailable).toBe(true);

		bridge.gitStatus.mockRejectedValueOnce(new Error("nope"));
		await usePiStore.getState().refreshGit();
		expect(usePiStore.getState().gitStatus).toBeNull();
		expect(usePiStore.getState().gitUnavailable).toBe(true);
	});

	it("drops an answer a newer read has already superseded", async () => {
		let answerSlow: (status: GitStatus | null) => void = () => undefined;
		const slow = new Promise<GitStatus | null>((resolve) => {
			answerSlow = resolve;
		});
		bridge.gitStatus.mockReturnValueOnce(slow).mockResolvedValueOnce({ root: "/w", branch: "newer", changes: [] });

		const first = usePiStore.getState().refreshGit();
		await usePiStore.getState().refreshGit();
		answerSlow({ root: "/w", branch: "stale", changes: [] });
		await first;

		expect(usePiStore.getState().gitStatus?.branch).toBe("newer");
	});
});

describe("live line counts", () => {
	it("re-reads the status when a tool call ends, instead of waiting for the settle", async () => {
		vi.useFakeTimers();
		try {
			bridge.gitStatus.mockResolvedValue({ root: "/w", branch: "master", changes: [] });
			const call: AgentEvent = {
				type: "tool_execution_end",
				toolCallId: "t1",
				toolName: "edit",
				sessionKey: "k-a",
				sessionPath: "/a.jsonl",
			};

			// The first write is read at once, so the panel does not lag a run.
			usePiStore.getState().handleEvent(call);
			expect(bridge.gitStatus).toHaveBeenCalledTimes(1);

			// The rest of a burst is coalesced: one trailing read covers them all.
			usePiStore.getState().handleEvent({ ...call, toolCallId: "t2" });
			usePiStore.getState().handleEvent({ ...call, toolCallId: "t3" });
			expect(bridge.gitStatus).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(800);
			expect(bridge.gitStatus).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("leaves a background session's tool calls to its settle", () => {
		vi.useFakeTimers();
		try {
			const call: AgentEvent = {
				type: "tool_execution_end",
				toolCallId: "t1",
				toolName: "edit",
				sessionKey: "k-b",
				sessionPath: "/b.jsonl",
			};

			usePiStore.getState().handleEvent(call);
			vi.advanceTimersByTime(1600);

			// The visible workspace is the active session's; a background run that
			// writes into the same folder is reported by its settle.
			expect(bridge.gitStatus).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("panel rendering", () => {
	it("renders the files tree with its empty state", () => {
		const html = renderToStaticMarkup(createElement(FilesPanel));
		expect(html).toContain("没有文件");
		// The section chrome (tabs, collapse) lives in the workspace panel now.
		expect(html).not.toContain("sidebar-section-head");
	});

	it("renders the git tree with its clean state", () => {
		const html = renderToStaticMarkup(createElement(GitPanel, { status: null, commits: [], unavailable: false }));
		expect(html).toContain("工作区无改动");
	});

	it("sums the tree's line counts above the list, without per-file numbers", () => {
		const status: GitStatus = {
			root: "/w",
			branch: "master",
			changes: [
				{ path: "a.ts", staged: false, unstaged: true, status: "modified", additions: 12, deletions: 3 },
				{ path: "b.ts", staged: false, unstaged: true, status: "untracked", additions: 7, deletions: 0 },
				// A binary change carries no counts and must not render a `+0 −0`.
				{ path: "c.bin", staged: false, unstaged: true, status: "modified" },
			],
		};
		const html = renderToStaticMarkup(createElement(GitPanel, { status, commits: [], unavailable: false }));

		expect(html).toContain('class="git-summary"');
		expect(html).toContain("3 个文件");
		expect(html).toContain("+19");
		expect(html).toContain("−3");
		// Only the total: the rows stay as short as the tree that holds them.
		expect(html).not.toContain("git-row-stats");
		expect(html).not.toContain("+12");
		expect(html).not.toContain("+7");
	});

	it("leaves the summary out of a clean tree", () => {
		const html = renderToStaticMarkup(
			createElement(GitPanel, { status: { root: "/w", changes: [] }, commits: [], unavailable: false }),
		);
		expect(html).not.toContain("git-summary");
	});

	it("marks each change with a single status glyph", () => {
		// Git's porcelain pairs (`??`, `UU`, `MM`) read as a broken icon in a
		// column this narrow: every row gets one glyph, with the staged/worktree
		// split left to the tooltip.
		const status: GitStatus = {
			root: "/w",
			branch: "master",
			changes: [
				{ path: "new.ts", staged: false, unstaged: true, status: "untracked" },
				{ path: "edited.ts", staged: false, unstaged: true, status: "modified" },
				{ path: "both.ts", staged: true, unstaged: true, status: "modified" },
				{ path: "conflict.ts", staged: true, unstaged: true, status: "conflicted" },
			],
		};
		const html = renderToStaticMarkup(createElement(GitPanel, { status, commits: [], unavailable: false }));
		const glyphs = [...html.matchAll(/class="git-row-letters" aria-hidden="true">([^<]*)</g)].map((m) => m[1]);
		// Rows come out path-sorted, one glyph each and never a pair.
		expect(glyphs).toEqual(["M", "!", "M", "U"]);
	});

	it("reports a missing repository through the body, not a crash", () => {
		const html = renderToStaticMarkup(createElement(GitPanel, { status: null, commits: [], unavailable: true }));
		expect(html).toContain("不是 git 仓库");
	});

	it("keeps the recent commits collapsed behind a head with their count", () => {
		const commits = [
			{ hash: "b2", shortHash: "b2", subject: "second", author: "Test", date: "2024-05-02T10:00:00+08:00" },
			{ hash: "a1", shortHash: "a1", subject: "first", author: "Test", date: "2024-05-01T10:00:00+08:00" },
		];
		const html = renderToStaticMarkup(
			createElement(GitPanel, { status: { root: "/w", changes: [] }, commits, unavailable: false }),
		);

		// The change tree owns the panel; the log opens on demand.
		expect(html).toContain("提交历史");
		expect(html).toContain('aria-label="搜索提交历史"');
		expect(html).not.toContain('role="searchbox"');
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain(">2</span>");
		expect(html).not.toContain("second");

		const pagedHtml = renderToStaticMarkup(
			createElement(GitPanel, {
				status: { root: "/w", changes: [] },
				commits,
				hasMoreCommits: true,
				unavailable: false,
			}),
		);
		expect(pagedHtml).toContain(">2+</span>");
	});

	it("leaves the history section out of a repository with no commits", () => {
		const html = renderToStaticMarkup(
			createElement(GitPanel, { status: { root: "/w", changes: [] }, commits: [], unavailable: false }),
		);
		expect(html).not.toContain("git-history");
	});

	it("swaps the tree to the selected commit's files under its header", () => {
		const files = [
			{ path: "a.ts", staged: false, unstaged: false, status: "modified" as const, additions: 2, deletions: 1 },
			{ path: "d/b.ts", staged: false, unstaged: false, status: "added" as const },
		];
		const html = renderToStaticMarkup(
			createElement(CommitChanges, {
				commit: commitFixture,
				files,
				failed: false,
				openPath: "a.ts",
				onOpenFile: () => undefined,
				onClose: () => undefined,
			}),
		);

		// The header names the browsing context; the arrow hands the tree back.
		expect(html).toContain("git-commit-head");
		expect(html).toContain("init");
		expect(html).toContain("1a2b3c4");
		expect(html).toContain("返回工作区变更");
		// The selected file is marked like an opened change; the working tree's
		// summary stays out of a commit's read-only tree.
		expect(html).toContain('data-open="true"');
		expect(html).toContain("git-row");
		expect(html).toContain("b.ts");
		expect(html).not.toContain("git-summary");
	});

	it("tells a loading, empty and unreadable commit apart", () => {
		const render = (files: GitChange[] | null, failed: boolean) =>
			renderToStaticMarkup(
				createElement(CommitChanges, {
					commit: commitFixture,
					files,
					failed,
					openPath: null,
					onOpenFile: () => undefined,
					onClose: () => undefined,
				}),
			);

		expect(render(null, false)).toContain(">…</div>");
		expect(render([], false)).toContain("该提交没有变更文件");
		expect(render(null, true)).toContain("无法读取该提交变更的文件");
	});

	it("links the two tabs to their panels and exposes file actions", () => {
		const html = renderToStaticMarkup(createElement(WorkspacePanel, { tab: "files", onTab: () => undefined }));
		expect(html).toContain("文件");
		expect(html).toContain(">Git</button>");
		expect(html).not.toContain(">记录</button>");
		expect(html).toContain('aria-label="刷新文件"');
		expect(html).toContain('aria-label="折叠全部文件夹"');
		expect(html.match(/role="tab"/g)).toHaveLength(2);
		expect(html.match(/role="tabpanel"/g)).toHaveLength(2);
		expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
		for (const [, id] of html.matchAll(/aria-controls="([^"]+)"/g)) {
			expect(html).toContain('id="' + id + '"');
		}
		expect(html).toContain('data-active="true"');
		expect(html).toMatch(/role="tabpanel"[^>]*data-active="false" aria-hidden="true" inert=""/);
		expect(html).not.toMatch(/role="tabpanel"[^>]*data-active="true"[^>]*inert/);
		expect(html).toContain('class="workspace-indicator" aria-hidden="true"');
		// The titlebar owns the panel switch.
		expect(html).not.toContain("rightbar-toggle");
		expect(html).not.toContain("收起");
	});

	it("selects Git as the second tab without opening a session outline", () => {
		const html = renderToStaticMarkup(createElement(WorkspacePanel, { tab: "git", onTab: () => undefined }));
		expect(html.match(/role="tab"/g)).toHaveLength(2);
		expect(html).toMatch(/role="tab" aria-controls="[^"]+git-panel" aria-selected="true"/);
		expect(html).toContain('class="git-changes"');
		expect(html).not.toContain("正在读取会话");
	});

	it("renders the branch chip as the switcher's trigger", () => {
		const html = renderToStaticMarkup(createElement(BranchChip, { branch: "main" }));
		expect(html).toContain('aria-haspopup="menu"');
		expect(html).toContain("main");
		// The branch list is fetched on open: the closed markup carries no menu.
		expect(html).not.toContain("git-branch-menu");
		// The git panel keeps its compact pill; the composer asks for the strip's
		// own button shape instead, so it matches the project chip beside it.
		expect(html).toContain('class="git-branch"');
		const strip = renderToStaticMarkup(createElement(BranchChip, { branch: "main", variant: "strip" }));
		expect(strip).toContain('class="strip-button"');
		expect(strip).not.toContain('class="git-branch"');
	});

	it("starts the workspace panel folded without an edge handle", () => {
		const html = renderToStaticMarkup(createElement(Rightbar));
		expect(html).toContain('data-collapsed="true"');
		expect(html).not.toContain("rightbar-toggle");
	});
});
