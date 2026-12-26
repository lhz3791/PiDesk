/**
 * Workspace switching.
 *
 * The reported bug was that switching to the parent folder left the app in the
 * previous workspace: the native picker can hand back the folder it was opened
 * in, no matter how far the user navigated. The switcher therefore resolves the
 * typed path itself, and these tests pin that resolution plus the store side of
 * the switch.
 */
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
	browseWorkspace,
	completeWorkspacePath,
	forgetRecentWorkspace,
	listWorkspaceFolders,
	mergeRecentWorkspaces,
	resolveWorkspacePath,
} from "../src/main/features/workspace/workspace";
import type { OpenWorkspace, PiStatusPayload, SessionSummary } from "../src/shared/protocol/types";
import { sessionState } from "./helpers/session";
import { emptyWorkspaceView } from "../src/renderer/src/features/workspace/model";

function workspaceTree(): string {
	const root = mkdtempSync(join(tmpdir(), "pidesk-workspace-"));
	mkdirSync(join(root, "project"));
	writeFileSync(join(root, "file.txt"), "");
	return root;
}

describe("resolveWorkspacePath", () => {
	it("accepts an existing folder as typed", () => {
		const root = workspaceTree();
		expect(resolveWorkspacePath(join(root, "project"), root)).toEqual({ ok: true, cwd: join(root, "project") });
	});

	it("walks up from the open workspace, which is the reported failure", () => {
		const root = workspaceTree();
		const base = join(root, "project");
		expect(resolveWorkspacePath("..", base)).toEqual({ ok: true, cwd: root });
		expect(resolveWorkspacePath("../project", base)).toEqual({ ok: true, cwd: join(root, "project") });
	});

	it("expands a leading tilde like a shell would", () => {
		const result = resolveWorkspacePath("~", "/");
		expect(result.ok && result.cwd).toBe(homedir());
	});

	it("rejects empty input, missing folders and files", () => {
		const root = workspaceTree();
		expect(resolveWorkspacePath("   ", root)).toEqual({ ok: false, reason: "missing" });
		expect(resolveWorkspacePath(join(root, "nope"), root)).toEqual({ ok: false, reason: "missing" });
		expect(resolveWorkspacePath(join(root, "file.txt"), root)).toEqual({ ok: false, reason: "not-directory" });
	});
});

describe("listWorkspaceFolders", () => {
	it("lists subfolders, and nothing else", () => {
		const root = mkdtempSync(join(tmpdir(), "pidesk-list-"));
		mkdirSync(join(root, "beta"));
		mkdirSync(join(root, "alpha"));
		mkdirSync(join(root, ".git"));
		writeFileSync(join(root, "notes.txt"), "");

		const listing = listWorkspaceFolders(root);

		expect(listing?.cwd).toBe(root);
		expect(listing?.folders.map((entry) => entry.name)).toEqual(["alpha", "beta"]);
		expect(listing?.folders[0]?.path).toBe(join(root, "alpha"));
	});

	it("follows a symlinked folder, since that is how projects are often kept", () => {
		const root = mkdtempSync(join(tmpdir(), "pidesk-link-"));
		const target = mkdtempSync(join(tmpdir(), "pidesk-link-target-"));
		symlinkSync(target, join(root, "linked"));

		expect(listWorkspaceFolders(root)?.folders.map((entry) => entry.name)).toEqual(["linked"]);
	});

	it("points at the folder above, and stops at the file system root", () => {
		const root = mkdtempSync(join(tmpdir(), "pidesk-up-"));
		expect(listWorkspaceFolders(root)?.parent).toBe(dirname(root));
		expect(listWorkspaceFolders("/")?.parent).toBeNull();
	});

	it("keeps hidden folders when they are all there is, so a dot-only home stays browsable", () => {
		// A fresh server login owns nothing but dot-folders (configs, the pi data
		// directory); filtering them out left the switcher empty with no way down.
		const root = mkdtempSync(join(tmpdir(), "pidesk-dots-"));
		mkdirSync(join(root, ".config"));
		mkdirSync(join(root, ".pi"));

		expect(listWorkspaceFolders(root)?.folders.map((entry) => entry.name)).toEqual([".config", ".pi"]);
	});

	it("returns nothing for a path that is not a readable folder", () => {
		const root = workspaceTree();
		expect(listWorkspaceFolders(join(root, "file.txt"))).toBeNull();
		expect(listWorkspaceFolders(join(root, "missing"))).toBeNull();
	});
});

describe("mergeRecentWorkspaces", () => {
	it("moves an already remembered folder to the top instead of duplicating it", () => {
		expect(mergeRecentWorkspaces(["/a", "/b", "/c"], "/b")).toEqual(["/b", "/a", "/c"]);
	});

	it("caps the list so the menu stays scrollable by eye", () => {
		const list = mergeRecentWorkspaces(["/a", "/b", "/c"], "/d", 3);
		expect(list).toEqual(["/d", "/a", "/b"]);
	});
});

describe("forgetRecentWorkspace", () => {
	it("drops exactly the removed folder and keeps the rest in order", () => {
		expect(forgetRecentWorkspace(["/a", "/b", "/c"], "/b")).toEqual(["/a", "/c"]);
	});

	it("leaves the list alone when the folder is not remembered", () => {
		expect(forgetRecentWorkspace(["/a"], "/b")).toEqual(["/a"]);
	});
});

/** A folder with siblings that share a start, the case completion has to narrow. */
function completionTree(): string {
	const root = mkdtempSync(join(tmpdir(), "pidesk-complete-"));
	mkdirSync(join(root, "project"));
	mkdirSync(join(root, "projects"));
	mkdirSync(join(root, "other"));
	mkdirSync(join(root, ".config"));
	writeFileSync(join(root, "profile"), "");
	return root;
}

describe("completeWorkspacePath", () => {
	it("offers the folders that extend the segment being typed", () => {
		const root = completionTree();
		const completion = completeWorkspacePath(join(root, "pro"), root);

		expect(completion.prefix).toBe("pro");
		expect(completion.matches).toEqual([join(root, "project"), join(root, "projects")]);
		// Tab narrows to what both share; it must not pick one of them for the user.
		expect(completion.common).toBe(join(root, "project"));
	});

	it("resolves a relative segment against the open workspace", () => {
		const root = completionTree();
		expect(completeWorkspacePath("oth", root).matches).toEqual([join(root, "other")]);
	});

	it("finishes the name and adds the separator when only one folder is left", () => {
		const root = completionTree();
		expect(completeWorkspacePath(join(root, "oth"), root).common).toBe(join(root, "other") + sep);
	});

	it("keeps hidden folders out until the typed name starts with a dot", () => {
		const root = completionTree();
		expect(completeWorkspacePath(join(root, "c"), root).matches).toEqual([]);
		expect(completeWorkspacePath(join(root, ".c"), root).matches).toEqual([join(root, ".config")]);
	});

	it("lists a folder's contents without inventing an insertion for an empty segment", () => {
		const root = completionTree();
		const completion = completeWorkspacePath(root + sep, root);

		expect(completion.matches).toHaveLength(3);
		expect(completion.common).toBe("");
	});

	it("answers with nothing when the parent folder does not exist", () => {
		const root = completionTree();
		expect(completeWorkspacePath(join(root, "missing", "x"), root)).toEqual({
			prefix: "x",
			common: "",
			matches: [],
		});
	});
});

describe("browseWorkspace", () => {
	it("lists the folder when the path is one, and completes it otherwise", () => {
		const root = completionTree();

		expect(browseWorkspace(join(root, "project"), root).listing?.folders).toEqual([]);
		// A path that is not a folder yet gets candidates instead of a stale listing.
		const partial = browseWorkspace(join(root, "pro"), root);
		expect(partial.listing).toBeNull();
		expect(partial.completion.matches).toHaveLength(2);
	});
});

const bridge = {
	start: vi.fn(),
	listSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	getProjectTrust: vi.fn(),
	setProjectTrust: vi.fn(),
	addWorkspace: vi.fn(),
	closeWorkspace: vi.fn(),
	reorderWorkspaces: vi.fn(),
	openWorkspaces: vi.fn(),
};

function open(cwd: string): OpenWorkspace {
	return { key: cwd, cwd, label: cwd.slice(1) };
}

function summary(cwd: string, file: string): SessionSummary {
	return {
		path: file,
		id: file,
		cwd,
		name: undefined,
		created: "2024-01-01T00:00:00Z",
		modified: "2024-01-02T00:00:00Z",
		messageCount: 1,
		firstMessage: "hello",
	};
}

function ready(cwd: string, key: string, file: string): PiStatusPayload {
	return { status: "ready", cwd, sessionKey: key, sessionPath: file };
}

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.listSessions.mockResolvedValue([]);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getMessages.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.getState.mockResolvedValue(sessionState("/w-a.jsonl"));
	bridge.getProjectTrust.mockResolvedValue(null);
	bridge.setProjectTrust.mockResolvedValue(true);
	bridge.start.mockResolvedValue(ready("/w-b", "k-b", "/w-b.jsonl"));
	bridge.openWorkspaces.mockResolvedValue([open("/w-a")]);
	bridge.addWorkspace.mockImplementation(async (cwd: string) => [open("/w-a"), open(cwd)]);
	bridge.closeWorkspace.mockResolvedValue([open("/w-a")]);
	bridge.reorderWorkspaces.mockImplementation(async (order: string[]) => order.map(open));
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

async function freshStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	store.setState({
		cwd: "/w-a",
		activeSessionKey: "k-a",
		status: "ready",
		session: sessionState("/w-a.jsonl"),
		notices: [],
	});
	return store;
}

describe("openWorkspace", () => {
	it("starts pi in the new folder and moves the workspace once it is ready", async () => {
		const store = await freshStore();
		store.getState().openWorkspaceDialog();
		expect(store.getState().workspaceDialogOpen).toBe(true);

		await store.getState().openWorkspace("/w-b");

		expect(bridge.start).toHaveBeenCalledWith({ cwd: "/w-b", sessionPath: undefined, restart: undefined });
		expect(store.getState().cwd).toBe("/w-b");
		expect(store.getState().workspaceDialogOpen).toBe(false);
	});

	it("inherits the active harness in a new folder even when the startup default differs", async () => {
		const store = await freshStore();
		const { useUiStore } = await import("../src/renderer/src/app/settings-store");
		useUiStore.setState({ loaded: true, defaultHarness: "pi" });
		store.setState({ activeHarness: "codex", activePath: "acp://codex/active" });
		bridge.start.mockResolvedValue({ ...ready("/w-b", "k-b", "acp://codex/new"), harnessId: "codex" });
		await store.getState().openWorkspace("/w-b");
		expect(bridge.start).toHaveBeenCalledExactlyOnceWith({ cwd: "/w-b", harnessId: "codex" });
		expect(store.getState().activeHarness).toBe("codex");
	});

	it("does not restart pi when the chosen folder is already open", async () => {
		const store = await freshStore();
		await store.getState().openWorkspace("/w-a");
		// Reopening the same folder would throw away the conversation on screen.
		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState().cwd).toBe("/w-a");
	});

	it("stays in the current folder when pi cannot start in the new one", async () => {
		const store = await freshStore();
		bridge.start.mockResolvedValue({ status: "error", cwd: "/w-b", message: "boom", sessionKey: "k-b" });

		await store.getState().openWorkspace("/w-b");

		// The sidebar must keep pointing at the folder the app actually runs in.
		expect(store.getState().cwd).toBe("/w-a");
		expect(store.getState().status).toBe("error");
	});

	it("starts pi without waiting for the project trust answer", async () => {
		const store = await freshStore();
		// Trust only feeds a notice, so a slow store must not delay the switch.
		let releaseTrust = () => {};
		bridge.getProjectTrust.mockImplementation(
			() =>
				new Promise((resolve) => {
					releaseTrust = () => resolve(null);
				}),
		);

		const switching = store.getState().openWorkspace("/w-b");
		// Adding the folder is a round trip of its own now; the trust answer must
		// still not be what the switch waits for.
		await vi.waitFor(() =>
			expect(bridge.start).toHaveBeenCalledWith({ cwd: "/w-b", sessionPath: undefined, restart: undefined }),
		);

		releaseTrust();
		await switching;
		expect(store.getState().trustNotice).toBeNull();
	});
});

/** A store that already has two folders open, with A on screen. */
async function multiStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	const a1 = summary("/w-a", "/w-a/s1.jsonl");
	const b1 = summary("/w-b", "/w-b/s1.jsonl");
	store.setState({
		cwd: "/w-a",
		activeWorkspaceKey: "/w-a",
		workspaceOrder: ["/w-a", "/w-b"],
		workspaces: {
			"/w-a": { ...emptyWorkspaceView(open("/w-a")), sessions: [a1], activePath: a1.path },
			"/w-b": { ...emptyWorkspaceView(open("/w-b")), sessions: [b1] },
		},
		sessions: [a1],
		activePath: a1.path,
		activeSessionKey: "k-a",
		status: "ready",
		session: sessionState(a1.path),
		notices: [],
	});
	return { store, a1, b1 };
}

describe("open workspaces", () => {
	it("keeps the folder being left intact and comes back to the same conversation", async () => {
		const { store, a1, b1 } = await multiStore();
		bridge.listSessions.mockImplementation(async (cwd: string) => (cwd === "/w-a" ? [a1] : [b1]));

		await store.getState().focusWorkspace("/w-b");

		// A folder entered for the first time opens a blank conversation; its
		// history is listed in the rail, not forced onto the screen.
		expect(bridge.start).toHaveBeenLastCalledWith({ cwd: "/w-b" });
		expect(store.getState().activeWorkspaceKey).toBe("/w-b");
		expect(store.getState().cwd).toBe("/w-b");
		// The folder being left keeps the session it was showing, not an empty view.
		expect(store.getState().workspaces["/w-a"]).toMatchObject({ activePath: a1.path, sessions: [a1] });

		bridge.start.mockResolvedValue(ready("/w-a", "k-a", a1.path));
		await store.getState().focusWorkspace("/w-a");

		// Coming back is different: that folder already had a conversation on screen.
		expect(bridge.start).toHaveBeenLastCalledWith({ cwd: "/w-a", sessionPath: a1.path });
		expect(store.getState().activeWorkspaceKey).toBe("/w-a");
		expect(store.getState().cwd).toBe("/w-a");
		expect(store.getState().sessions.map((entry) => entry.path)).toEqual([a1.path]);
	});

	it("keeps the blank session a folder was left on instead of resurrecting its history", async () => {
		const { store } = await multiStore();
		// The folder is left on a blank session, which has no path of its own. The
		// newest file used to be reopened here, so the blank the user came back for
		// was replaced by old history on every switch. Both the view and the flat
		// state have to say "blank": leaving the folder captures the flat one.
		store.setState((state) => ({
			activePath: undefined,
			session: sessionState(undefined),
			blankSessionPath: "/w-a/fresh.jsonl",
			workspaces: {
				...state.workspaces,
				"/w-a": { ...state.workspaces["/w-a"]!, activePath: undefined, blankSessionPath: "/w-a/fresh.jsonl" },
			},
		}));

		await store.getState().focusWorkspace("/w-b");
		bridge.start.mockResolvedValue(ready("/w-a", "k-a", "/w-a/fresh.jsonl"));
		await store.getState().focusWorkspace("/w-a");

		expect(bridge.start).toHaveBeenLastCalledWith({ cwd: "/w-a" });
	});

	it("re-reads a folder that has no listing yet before reopening its conversation", async () => {
		const { store, b1 } = await multiStore();
		// A folder that was just added has an empty view; the conversation the window
		// was showing is only in the listing, so deciding from the empty view would
		// reopen a blank and lose the place the user left.
		store.setState((state) => ({
			workspaces: {
				...state.workspaces,
				"/w-b": { ...state.workspaces["/w-b"]!, sessions: [], activePath: b1.path },
			},
		}));
		bridge.listSessions.mockImplementation(async (cwd: string) => (cwd === "/w-b" ? [b1] : []));

		await store.getState().focusWorkspace("/w-b");

		expect(bridge.listSessions).toHaveBeenCalledWith("/w-b");
		expect(bridge.start).toHaveBeenLastCalledWith({ cwd: "/w-b", sessionPath: b1.path });
	});

	it("closes the open folder by moving to a neighbour first", async () => {
		const { store, b1 } = await multiStore();
		bridge.start.mockResolvedValue(ready("/w-b", "k-b", b1.path));
		bridge.closeWorkspace.mockResolvedValue([open("/w-b")]);

		await store.getState().closeWorkspace("/w-a");

		expect(bridge.closeWorkspace).toHaveBeenCalledWith("/w-a");
		expect(store.getState().workspaceOrder).toEqual(["/w-b"]);
		expect(store.getState().activeWorkspaceKey).toBe("/w-b");
		expect(store.getState().workspaces["/w-a"]).toBeUndefined();
	});

	it("keeps the folder open when the neighbour cannot open", async () => {
		const { store } = await multiStore();
		bridge.start.mockResolvedValue({ status: "error", cwd: "/w-b", message: "boom", sessionKey: "k-b" });

		await store.getState().closeWorkspace("/w-a");

		// Closing now would leave the rail pointing at a folder nothing can address.
		expect(bridge.closeWorkspace).not.toHaveBeenCalled();
		expect(store.getState().workspaceOrder).toEqual(["/w-a", "/w-b"]);
		expect(store.getState().activeWorkspaceKey).toBe("/w-a");
	});

	it("re-reads a background folder's listing without touching the open one", async () => {
		const { store, a1 } = await multiStore();
		const b2 = summary("/w-b", "/w-b/s2.jsonl");
		bridge.listSessions.mockResolvedValue([b2]);

		await store.getState().refreshWorkspaceSessions("/w-b");

		expect(bridge.listSessions).toHaveBeenCalledWith("/w-b");
		expect(store.getState().sessions.map((entry) => entry.path)).toEqual([a1.path]);
		expect(store.getState().workspaces["/w-b"]?.sessions.map((entry) => entry.path)).toEqual([b2.path]);
	});

	it("reorders open folders optimistically and persists the new order", async () => {
		const { store } = await multiStore();
		const { moveWorkspaceOrder } = await import("../src/renderer/src/features/workspace/model");
		expect(moveWorkspaceOrder(["/w-a", "/w-b", "/w-c"], "/w-a", "/w-c", false)).toEqual(["/w-b", "/w-a", "/w-c"]);
		expect(moveWorkspaceOrder(["/w-a", "/w-b", "/w-c"], "/w-a", "/w-c", true)).toEqual(["/w-b", "/w-c", "/w-a"]);
		expect(moveWorkspaceOrder(["/w-a", "/w-b"], "/w-a", "/w-b", false)).toEqual(["/w-a", "/w-b"]);

		// A no-op drop skips IPC completely.
		await store.getState().reorderWorkspaces("/w-a", "/w-b", false);
		expect(bridge.reorderWorkspaces).not.toHaveBeenCalled();

		// Moving /w-a after /w-b updates the order immediately and calls main.
		await store.getState().reorderWorkspaces("/w-a", "/w-b", true);
		expect(bridge.reorderWorkspaces).toHaveBeenCalledWith(["/w-b", "/w-a"]);
		expect(store.getState().workspaceOrder).toEqual(["/w-b", "/w-a"]);
		expect(store.getState().activeWorkspaceKey).toBe("/w-a");
	});

	it("restores the previous order and notifies when saving a reorder fails", async () => {
		const { store } = await multiStore();
		bridge.reorderWorkspaces.mockRejectedValueOnce(new Error("disk full"));

		await store.getState().reorderWorkspaces("/w-a", "/w-b", true);

		expect(store.getState().workspaceOrder).toEqual(["/w-a", "/w-b"]);
		expect(store.getState().notices.at(-1)?.level).toBe("error");
	});
});

describe("rememberProjectTrust", () => {
	it("persists allow without restarting the active process", async () => {
		const store = await freshStore();
		store.setState({
			trustNotice: { cwd: "/w-a", saved: null, needsDecision: true, sessionOnly: true },
		});
		await store.getState().rememberProjectTrust(true);
		expect(bridge.setProjectTrust).toHaveBeenCalledWith("/w-a", true);
		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState().trustNotice).toBeNull();
		expect(store.getState().notices.at(-1)).toMatchObject({
			level: "info",
			message: "Project resources will load automatically in this app",
		});
	});

	it("persists deny and restarts when idle, leaving trustNotice cleared", async () => {
		const store = await freshStore();
		bridge.start.mockResolvedValue(ready("/w-a", "k-a", "/w-a.jsonl"));
		bridge.getProjectTrust.mockResolvedValue({ cwd: "/w-a", saved: false, needsDecision: true, sessionOnly: false });
		store.setState({
			cwd: "/w-a",
			activePath: "/w-a.jsonl",
			trustNotice: { cwd: "/w-a", saved: null, needsDecision: true, sessionOnly: true },
		});
		await store.getState().rememberProjectTrust(false);
		expect(bridge.setProjectTrust).toHaveBeenCalledWith("/w-a", false);
		expect(bridge.start).toHaveBeenCalledWith({ cwd: "/w-a", sessionPath: "/w-a.jsonl", restart: true });
		expect(store.getState().trustNotice).toBeNull();
		expect(store.getState().notices.at(-1)).toMatchObject({
			level: "info",
			message: "This project's pi resources stay unloaded",
		});
	});

	it("keeps the notice when denying while a response is streaming", async () => {
		const store = await freshStore();
		const notice = { cwd: "/w-a", saved: null, needsDecision: true, sessionOnly: true };
		store.setState({ trustNotice: notice, runningSessions: { "k-a": true } });
		await store.getState().rememberProjectTrust(false);
		expect(bridge.setProjectTrust).not.toHaveBeenCalled();
		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState().trustNotice).toEqual(notice);
		expect(store.getState().notices.at(-1)?.level).toBe("warning");
	});
});
