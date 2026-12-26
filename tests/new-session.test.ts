/**
 * One untouched new session.
 *
 * Every pi process owns exactly one session, so pressing "New session" again on
 * a blank view must focus that view instead of spawn another child process and
 * adding another untitled row to the sidebar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent, PiStatusPayload, SessionSummary } from "../src/shared/protocol/types";
import { emptyWorkspaceView } from "../src/renderer/src/features/workspace/model";
import { sessionState } from "./helpers/session";

const listed: SessionSummary[] = [
	{
		path: "/s/a.jsonl",
		id: "a",
		cwd: "/w",
		created: "",
		modified: "2024-01-02T00:00:00Z",
		messageCount: 2,
		firstMessage: "hello",
	},
];

function ready(key: string, file: string): PiStatusPayload {
	return { status: "ready", sessionKey: key, sessionPath: file, cwd: "/w" };
}

function userMessage(key: string, file: string): AgentEvent {
	return {
		type: "message_end",
		sessionKey: key,
		sessionPath: file,
		message: { role: "user", content: "hello", timestamp: 1 },
	};
}

const bridge = {
	start: vi.fn(),
	getProjectTrust: vi.fn(),
	newSession: vi.fn(),
	switchSession: vi.fn(),
	listSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	deleteSessions: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.getProjectTrust.mockResolvedValue(null);
	bridge.listSessions.mockResolvedValue(listed);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getMessages.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.newSession.mockResolvedValue(ready("k-new", "/s/new.jsonl"));
	bridge.switchSession.mockImplementation(async (path: string) =>
		path === "/s/new.jsonl" ? ready("k-new", path) : ready("k-a", path),
	);
	bridge.deleteSessions.mockImplementation(async (paths: string[]) => ({
		deleted: paths,
		failed: [],
		movedToTrash: paths.length,
		permanentlyDeleted: 0,
	}));
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

async function freshStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	bridge.getState.mockImplementation(async () =>
		sessionState(store.getState().activeSessionKey === "k-new" ? "/s/new.jsonl" : "/s/a.jsonl"),
	);
	store.setState({
		cwd: "/w",
		activeSessionKey: "k-a",
		status: "ready",
		session: sessionState("/s/a.jsonl"),
		items: [{ id: "u1", kind: "user", text: "hello", timestamp: 1 }],
		sessions: listed,
		blankSessionPath: undefined,
		notices: [],
	});
	return store;
}

describe("new session limit", () => {
	it("keeps the composer's harness across new chats without changing the global default", async () => {
		const store = await freshStore();
		const { useUiStore } = await import("../src/renderer/src/app/settings-store");
		const path = "acp://opencode/first";
		bridge.newSession.mockResolvedValueOnce({ ...ready("oc", path), harnessId: "opencode" });
		const switching = store.getState().newSession({ harnessId: "opencode" });
		expect(store.getState()).toMatchObject({ opening: { harnessId: "opencode" }, activeHarness: "pi" });
		await switching;
		expect(store.getState().opening).toBeNull();
		store.getState().handleEvent(userMessage("oc", path));

		bridge.newSession.mockResolvedValueOnce({ ...ready("oc2", "acp://opencode/next"), harnessId: "opencode" });
		await store.getState().newSession();
		expect(bridge.newSession).toHaveBeenNthCalledWith(2, "/w", "opencode");
		expect(store.getState().activeHarness).toBe("opencode");
		expect(useUiStore.getState()).toMatchObject({ defaultHarness: "pi", dirty: false });

		await store.getState().newSession({ harnessId: "pi" });
		expect(bridge.newSession).toHaveBeenLastCalledWith("/w");
		expect(store.getState().activeHarness).toBe("pi");
	});

	it("rejects mixed archive selections before replacing the active chat", async () => {
		const store = await freshStore();
		store.setState({ activePath: "/s/a.jsonl" });
		await store.getState().archiveSessions(["/s/a.jsonl", "acp://opencode/other"]);
		expect(bridge.newSession).not.toHaveBeenCalled();
		expect(store.getState().activePath).toBe("/s/a.jsonl");
	});

	it("drops a failed resume's writer warning on a successful new chat but keeps other errors", async () => {
		const store = await freshStore();
		store.getState().pushNotice("error", "Unrelated failure");
		bridge.switchSession.mockResolvedValueOnce({
			status: "error",
			message: "thread-store conflict: thread old already has an active writer",
		});
		await store.getState().switchSession("acp://codex/old");
		expect(store.getState().notices.at(-1)?.message).toBe("This Codex session is in use by another process");

		bridge.newSession.mockResolvedValueOnce({ ...ready("cx", "acp://codex/fresh"), harnessId: "codex" });
		await store.getState().newSession({ harnessId: "codex" });
		expect(store.getState().status).toBe("ready");
		expect(store.getState().notices.map((notice) => notice.message)).toEqual(["Unrelated failure"]);
	});

	it("recovers an already open blank after a failed attempt to resume a locked thread", async () => {
		const store = await freshStore();
		const blank = "acp://codex/blank";
		bridge.newSession.mockResolvedValue({ ...ready("cx", blank), harnessId: "codex" });
		await store.getState().newSession({ harnessId: "codex" });
		bridge.switchSession.mockResolvedValueOnce({ status: "error", message: "thread old already has an active writer" });
		await store.getState().switchSession("acp://codex/old");
		await store.getState().newSession({ harnessId: "codex" });
		expect(store.getState()).toMatchObject({ activePath: blank, status: "ready", notices: [] });
	});

	it("clears a rejected switch warning when refocusing a healthy blank without opening twice", async () => {
		const store = await freshStore();
		bridge.newSession.mockResolvedValue({ ...ready("cx", "acp://codex/blank"), harnessId: "codex" });
		await store.getState().newSession({ harnessId: "codex" });
		bridge.switchSession.mockRejectedValueOnce(new Error("Codex thread retained by PiDesk"));
		await store.getState().switchSession("acp://codex/old");
		expect(store.getState().notices).toHaveLength(1);
		await store.getState().newSession({ harnessId: "codex" });
		expect(bridge.newSession).toHaveBeenCalledTimes(1);
		expect(store.getState().notices).toEqual([]);
	});

	it("forgets a reaped Codex blank in its own workspace without clearing the current one", async () => {
		const store = await freshStore();
		const other = emptyWorkspaceView({ key: "other", cwd: "/other", label: "Other" });
		const path = "acp://codex/expired";
		store.setState({
			blankSessionPath: "/s/new.jsonl",
			workspaces: { other: { ...other, blankSessionPath: path } },
		});
		store.getState().handleStatus({ status: "stopped", sessionKey: "cx", sessionPath: path, cwd: other.cwd });
		expect(store.getState().workspaces.other?.blankSessionPath).toBeUndefined();
		expect(store.getState().blankSessionPath).toBe("/s/new.jsonl");
	});

	it.each(["old", "replacement"])(
		"lets the native registry choose the %s Codex blank without resuming an ID",
		async (id) => {
			const store = await freshStore();
			const path = "acp://codex/" + id;
			store.setState({ blankSessionPath: "acp://codex/old" });
			bridge.newSession.mockResolvedValueOnce({ ...ready("cx", path), harnessId: "codex" });
			await store.getState().newSession({ harnessId: "codex" });
			await store.getState().newSession({ harnessId: "codex" });
			expect(bridge.switchSession).not.toHaveBeenCalled();
			expect(bridge.newSession).toHaveBeenCalledExactlyOnceWith("/w", "codex");
			expect(store.getState()).toMatchObject({ activePath: path, blankSessionPath: path, notices: [] });
		},
	);

	it("returns to a blank in another project even if its process retired before the status arrived", async () => {
		const store = await freshStore();
		const other = emptyWorkspaceView({ key: "other", cwd: "/other", label: "Other" });
		const path = "acp://codex/expired";
		store.setState({ workspaces: { other: { ...other, blankSessionPath: path } } });
		bridge.newSession.mockResolvedValueOnce({ ...ready("cx", "acp://codex/new"), cwd: "/other", harnessId: "codex" });
		await store.getState().openWorkspaceSession("other", path);
		expect(bridge.newSession).toHaveBeenCalledExactlyOnceWith("/other", "codex");
		expect(bridge.switchSession).not.toHaveBeenCalled();
		expect(store.getState()).toMatchObject({ cwd: "/other", blankSessionPath: "acp://codex/new", notices: [] });
	});

	it("restarts blank Codex threads without a rollout and resumes saved threads by ID", async () => {
		const store = await freshStore();
		const path = "acp://codex/blank";
		store.setState({ activeHarness: "codex", activePath: path, blankSessionPath: path });
		bridge.start.mockResolvedValueOnce({ ...ready("cx", "acp://codex/new"), harnessId: "codex" });
		await store.getState().applyModelProviders();
		expect(bridge.start).toHaveBeenCalledWith({ cwd: "/w", restart: true, harnessId: "codex", sessionPath: undefined });
		expect(store.getState().blankSessionPath).toBe("acp://codex/new");

		const saved = "acp://codex/saved";
		bridge.start.mockResolvedValueOnce({ ...ready("saved", saved), harnessId: "codex" });
		await store.getState().start({ cwd: "/w", restart: true, sessionPath: saved });
		expect(bridge.start).toHaveBeenLastCalledWith({ cwd: "/w", restart: true, sessionPath: saved });
	});

	it("opens one untouched session and focuses it on the next press", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		expect(bridge.newSession).toHaveBeenCalledTimes(1);
		expect(store.getState().blankSessionPath).toBe("/s/new.jsonl");
		expect(store.getState().activeSessionKey).toBe("k-new");

		await store.getState().newSession();
		expect(bridge.newSession).toHaveBeenCalledTimes(1);
		expect(bridge.switchSession).not.toHaveBeenCalled();
	});

	it("closes the inline viewer when a new session takes over", async () => {
		const store = await freshStore();
		store.setState({ previewPath: "/w/src/a.ts" });

		await store.getState().newSession();

		expect(store.getState().previewPath).toBeNull();
	});

	it("allows another one once the blank session holds a message", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		store.getState().handleEvent(userMessage("k-new", "/s/new.jsonl"));
		expect(store.getState().blankSessionPath).toBeUndefined();

		bridge.newSession.mockResolvedValueOnce(ready("k-newer", "/s/newer.jsonl"));
		await store.getState().newSession();
		expect(bridge.newSession).toHaveBeenCalledTimes(2);
		expect(store.getState().blankSessionPath).toBe("/s/newer.jsonl");
	});

	it("focuses a blank session left in the background instead of opening another", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		await store.getState().switchSession("/s/a.jsonl");
		expect(store.getState().activeSessionKey).toBe("k-a");
		bridge.switchSession.mockClear();

		await store.getState().newSession();
		expect(bridge.newSession).toHaveBeenCalledTimes(1);
		expect(bridge.switchSession).toHaveBeenCalledWith("/s/new.jsonl", "/w");
		expect(store.getState().activeSessionKey).toBe("k-new");
	});

	it("returns to the requested harness's blank even when another harness is active", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		bridge.switchSession.mockResolvedValueOnce({ ...ready("cx", "acp://codex/old"), harnessId: "codex" });
		await store.getState().switchSession("acp://codex/old");
		await store.getState().newSession({ harnessId: "pi" });
		expect(bridge.switchSession).toHaveBeenLastCalledWith("/s/new.jsonl", "/w");
		expect(bridge.newSession).toHaveBeenCalledTimes(1);
		expect(store.getState()).toMatchObject({ activeHarness: "pi", activeSessionKey: "k-new" });
	});

	it("does not switch to a different harness's blank when opening a new session", async () => {
		const store = await freshStore();
		store.setState({ blankSessionPath: "acp://codex/blank" });
		await store.getState().newSession({ harnessId: "pi" });
		expect(bridge.switchSession).not.toHaveBeenCalled();
		expect(bridge.newSession).toHaveBeenCalledWith("/w");
	});

	it("opens a fresh blank when the remembered one no longer has a process", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		await store.getState().switchSession("/s/a.jsonl");
		// The untouched session lives only in its process: once that one was retired
		// its path cannot be opened again, and the button still owes a blank.
		bridge.switchSession.mockRejectedValueOnce(new Error("no process owns that session"));
		bridge.newSession.mockResolvedValueOnce(ready("k-fresh", "/s/fresh.jsonl"));

		await store.getState().newSession();

		expect(bridge.newSession).toHaveBeenCalledTimes(2);
		expect(store.getState().activeSessionKey).toBe("k-fresh");
		expect(store.getState().blankSessionPath).toBe("/s/fresh.jsonl");
	});

	it("starts a replacement when the blank session is deleted", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		bridge.newSession.mockResolvedValueOnce(ready("k-replacement", "/s/replacement.jsonl"));

		await store.getState().deleteOne("/s/new.jsonl");
		expect(bridge.newSession).toHaveBeenCalledTimes(2);
		expect(bridge.deleteSessions).toHaveBeenCalledWith(["/s/new.jsonl"]);
		// The deleted blank must not stay recorded; the replacement is the new one.
		expect(store.getState().blankSessionPath).toBe("/s/replacement.jsonl");
	});

	it("deleting another session focuses the background blank instead of opening a second one", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		await store.getState().switchSession("/s/a.jsonl");
		expect(store.getState().activeSessionKey).toBe("k-a");
		bridge.newSession.mockClear();

		// The blank stays untouched in the background, so deleting the open session
		// must move onto it, not spawn a fresh one next to it (two untitled rows).
		await store.getState().deleteOne("/s/a.jsonl");
		expect(bridge.newSession).not.toHaveBeenCalled();
		expect(bridge.switchSession).toHaveBeenCalledWith("/s/new.jsonl", "/w");
		expect(store.getState().activeSessionKey).toBe("k-new");
		expect(bridge.deleteSessions).toHaveBeenCalledWith(["/s/a.jsonl"]);
	});

	it("falls back to a replacement when the background blank can no longer be focused", async () => {
		const store = await freshStore();
		await store.getState().newSession();
		await store.getState().switchSession("/s/a.jsonl");
		bridge.newSession.mockClear();
		bridge.switchSession.mockResolvedValueOnce({ status: "error", message: "session is gone" });

		await store.getState().deleteOne("/s/a.jsonl");
		expect(bridge.newSession).toHaveBeenCalledTimes(1);
		expect(bridge.deleteSessions).toHaveBeenCalledWith(["/s/a.jsonl"]);
		expect(store.getState().activeSessionKey).toBe("k-new");
	});
});
