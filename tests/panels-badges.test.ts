import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Titlebar } from "../src/renderer/src/app/Titlebar";
import { WorkspacePanel } from "../src/renderer/src/features/workspace/components/WorkspacePanel";
import type { GitStatus } from "../src/shared/protocol/types";

const storeState = vi.hoisted(() => ({
	cwd: "/w",
	activeSessionKey: undefined as string | undefined,
	activeWorkspaceKey: "ws-a",
	workspaces: {},
	workspaceOrder: [] as string[],
	blankSessionPath: undefined as string | undefined,
	sessions: [],
	archivedSessions: [],
	runningSessions: {},
	finishedSessions: {},
	opening: null,
	selection: null,
	status: "error",
	runtimeMissing: true,
	dormant: false,
	sessionPreview: null,
	items: [],
	queue: { steering: [], followUp: [] },
	autoContinue: null,
	pendingUi: [],
	gitEpoch: 0,
	gitStatus: null as GitStatus | null,
	gitCommits: [],
	gitCommitsHasMore: false,
	gitUnavailable: false,
	gitCommitting: false,
	previewPath: null,
	diffChange: null,
	diffCommit: null,
	commitFile: null,
	commitFiles: null,
	commitFilesFailed: false,
	session: null,
	refreshGit: vi.fn(),
	loadMoreCommits: vi.fn(),
	commitChanges: vi.fn(),
	pushChanges: vi.fn(),
	stageChange: vi.fn(),
	unstageChange: vi.fn(),
	discardChange: vi.fn(),
	openDiff: vi.fn(),
	openPreview: vi.fn(),
	openCommit: vi.fn(),
	closeCommit: vi.fn(),
	openCommitFile: vi.fn(),
	pushNotice: vi.fn(),
	restartAgent: vi.fn(),
}));

vi.mock("../src/renderer/src/app/store", () => ({
	usePiStore: Object.assign((selector: (state: typeof storeState) => unknown) => selector(storeState), {
		getState: () => storeState,
		subscribe: () => () => undefined,
	}),
}));

beforeEach(() => {
	storeState.gitStatus = null;
	storeState.gitUnavailable = false;
	storeState.runtimeMissing = true;
	storeState.activeSessionKey = undefined;
	storeState.gitCommitting = false;
});

describe("kernel-independent git toolbar and titlebar toggle", () => {
	it("enables native git quick-commit without any kernel or session when changes exist", () => {
		storeState.gitStatus = {
			root: "/w",
			branch: "main",
			changes: [{ path: "a.ts", staged: false, unstaged: true, status: "modified" }],
		};

		const html = renderToStaticMarkup(createElement(WorkspacePanel, { tab: "git", onTab: () => undefined }));
		expect(html).toContain("git-quick-commit");
		expect(html).not.toMatch(/git-quick-commit"[^>]*disabled=""/);
	});

	it("disables git quick-commit when the working tree is clean", () => {
		storeState.gitStatus = { root: "/w", branch: "main", changes: [] };
		const html = renderToStaticMarkup(createElement(WorkspacePanel, { tab: "git", onTab: () => undefined }));
		expect(html).toMatch(/git-quick-commit"[^>]*disabled=""/);
	});

	it("keeps the titlebar rightbar toggle free of session change counts", () => {
		storeState.gitStatus = {
			root: "/w",
			branch: "main",
			changes: [{ path: "a.ts", staged: false, unstaged: true, status: "modified" }],
		};
		const html = renderToStaticMarkup(
			createElement(Titlebar, {
				sidebarCollapsed: false,
				rightbarCollapsed: true,
				toggleSidebar: () => undefined,
				toggleRightbar: () => undefined,
				onSearch: () => undefined,
				onNavigate: () => undefined,
			}),
		);
		expect(html).not.toContain("titlebar-badge");
		expect(html).not.toContain(">1</span>");
		expect(html).toContain('title="展开右侧栏 (Ctrl+\\)"');
	});
});
