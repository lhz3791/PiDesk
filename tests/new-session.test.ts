/**
 * One untouched new session.
 *
 * Every pi process owns exactly one session, so pressing "New session" again on
 * a blank view must focus that view instead of spawn another child process and
 * adding another untitled row to the sidebar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent, PiStatusPayload, SessionSummary } from "../src/shared/protocol/types";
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
