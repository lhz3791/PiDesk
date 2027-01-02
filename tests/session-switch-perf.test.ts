import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetPiStore, usePiStore } from "../src/renderer/src/app/store";
import { forgetSessionKey, forgetSessionPath } from "../src/renderer/src/features/chat/buffers";
import type {
	ModelSummary,
	PiStatusPayload,
	SessionSummary,
	ThinkingLevel,
	TranscriptMessage,
	TranscriptPage,
} from "../src/shared/protocol/types";
import { sessionState } from "./helpers/session";

const sessionA: SessionSummary = {
	path: "/w/a.jsonl",
	id: "a",
	cwd: "/w",
	name: "Session A",
	created: "2026-01-01T00:00:00Z",
	modified: "2026-01-01T00:00:00Z",
	messageCount: 2,
	firstMessage: "hi a",
};
const sessionB: SessionSummary = {
	path: "/w/b.jsonl",
	id: "b",
	cwd: "/w",
	name: "Session B",
	created: "2026-01-01T00:00:00Z",
	modified: "2026-01-01T00:01:00Z",
	messageCount: 2,
	firstMessage: "hi b",
};

const modelList: ModelSummary[] = [
	{
		provider: "anthropic",
		id: "claude-sonnet",
		name: "Sonnet",
		api: "anthropic-messages",
		reasoning: true,
		input: ["text"],
		contextWindow: 200_000,
		maxTokens: 16_000,
	},
];
const thinkingList: ThinkingLevel[] = ["low", "high"];

function history(text: string): TranscriptMessage[] {
	return [{ role: "user", content: text, timestamp: 1 }];
}

function ready(key: string, path: string, extra: Partial<PiStatusPayload> = {}): PiStatusPayload {
	return {
		cwd: "/w",
		status: "ready",
		sessionKey: key,
		sessionPath: path,
		state: sessionState(path, { messageCount: 2 }),
		...extra,
	};
}

const bridge = {
	start: vi.fn(),
	switchSession: vi.fn(),
	getMessages: vi.fn(async () => history("live")),
	getMessagesPage: vi.fn<(key: string, before: number, limit?: number) => Promise<TranscriptPage>>(),
	getAvailableModels: vi.fn(async () => modelList),
	getAvailableThinkingLevels: vi.fn(async () => thinkingList),
	getSessionStats: vi.fn(async () => null),
	getProjectTrust: vi.fn(async () => ({ cwd: "/w", saved: true, needsDecision: false, sessionOnly: false })),
	listSessions: vi.fn(async () => [sessionA, sessionB]),
	listArchivedSessions: vi.fn(async () => []),
	getLiveSessions: vi.fn(async () => []),
};

beforeEach(() => {
	resetPiStore();
	for (const fn of Object.values(bridge)) fn.mockClear();
	bridge.getMessages.mockResolvedValue(history("live"));
	bridge.getAvailableModels.mockResolvedValue(modelList);
	bridge.getAvailableThinkingLevels.mockResolvedValue(thinkingList);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.listSessions.mockResolvedValue([sessionA, sessionB]);
	vi.stubGlobal("window", { pi: bridge });
});

afterEach(() => vi.unstubAllGlobals());

async function freshStore() {
	usePiStore.setState({
		cwd: "/w",
		activeWorkspaceKey: "/w",
		status: "ready",
		activeSessionKey: "k-a1",
		activePath: "/w/a.jsonl",
		sessions: [sessionA, sessionB],
		session: sessionState("/w/a.jsonl", { messageCount: 1 }),
		items: [{ id: "u-a", kind: "user", text: "cached A", timestamp: 1 }],
		tools: { t1: { toolCallId: "t1", toolName: "read", args: {}, output: "out", status: "success", startedAt: 1 } },
	});
	return usePiStore;
}

describe("session switch performance optimizations", () => {
	it("preserves path-keyed preview across sessionKey rotation and clears it on failure or forget", async () => {
		const store = await freshStore();

		bridge.switchSession.mockResolvedValueOnce(ready("k-b", "/w/b.jsonl", { transcript: history("from B") }));
		await store.getState().switchSession("/w/b.jsonl");
		// Simulate try_reuse_idle retiring A's old sessionKey while B is active.
		forgetSessionKey("k-a1");

		let resolveSwitch!: (payload: PiStatusPayload) => void;
		bridge.switchSession.mockImplementationOnce(
			() => new Promise<PiStatusPayload>((resolve) => (resolveSwitch = resolve)),
		);
		const pending = store.getState().switchSession("/w/a.jsonl");
		expect(store.getState().openingPreview?.path).toBe("/w/a.jsonl");
		expect(store.getState().openingPreview?.items.map((i) => i.text)).toEqual(["cached A"]);
		expect(store.getState().openingPreview?.tools.t1?.output).toBe("out");
		// Leaving session stays intact while opening.
		expect(store.getState().items.map((i) => i.text)).toEqual(["from B"]);

		resolveSwitch(ready("k-a2", "/w/a.jsonl", { transcript: history("fresh A") }));
		await pending;
		expect(store.getState().openingPreview).toBeNull();
		expect(store.getState().items.map((i) => i.text)).toEqual(["fresh A"]);

		// Failure clears openingPreview and keeps the current view.
		bridge.switchSession.mockRejectedValueOnce(new Error("boom"));
		await store.getState().switchSession("/w/b.jsonl");
		expect(store.getState().openingPreview).toBeNull();
		expect(store.getState().activePath).toBe("/w/a.jsonl");

		// forgetSessionPath evicts the path cache entry once away from that session.
		bridge.switchSession.mockResolvedValueOnce(ready("k-b2", "/w/b.jsonl", { transcript: history("from B2") }));
		await store.getState().switchSession("/w/b.jsonl");
		forgetSessionPath("/w/a.jsonl");
		bridge.switchSession.mockImplementationOnce(
			() => new Promise<PiStatusPayload>((resolve) => (resolveSwitch = resolve)),
		);
		const pendingAfterForget = store.getState().switchSession("/w/a.jsonl");
		expect(store.getState().openingPreview).toBeNull();
		resolveSwitch(ready("k-a3", "/w/a.jsonl", { transcript: history("reloaded A") }));
		await pendingAfterForget;
	});

	it("keeps the preview through key retirement and activates before Pi returns the live page", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValueOnce(ready("k-b", sessionB.path, { transcript: history("B") }));
		await store.getState().switchSession(sessionB.path);
		expect(bridge.switchSession).toHaveBeenCalledWith(sessionB.path, "/w");

		let finish!: (page: TranscriptPage) => void;
		bridge.getMessagesPage.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
		bridge.switchSession.mockResolvedValueOnce(ready("k-a2", sessionA.path));
		const pending = store.getState().switchSession(sessionA.path);
		expect(bridge.switchSession).toHaveBeenCalledWith(sessionA.path, "/w", true);
		store.getState().handleStatus({ status: "stopped", retired: true, sessionKey: "k-b", sessionPath: sessionB.path });
		expect(store.getState().openingPreview?.path).toBe(sessionA.path);
		expect(store.getState().opening?.path).toBe(sessionA.path);
		await pending;
		expect(store.getState().activeSessionKey).toBe("k-a2");
		expect(store.getState().opening).toBeNull();
		expect(store.getState().items[0]?.text).toBe("cached A");
		expect(bridge.getMessagesPage).toHaveBeenCalledWith("k-a2", Number.MAX_SAFE_INTEGER);
		expect(bridge.getMessages).not.toHaveBeenCalled();
		finish({ messages: history("live A"), offset: 9, total: 10, hasMore: true });
		await vi.waitFor(() => expect(store.getState().items[0]?.text).toBe("live A"));
		expect(store.getState().transcriptOffset).toBe(9);
		expect(store.getState().transcriptTotal).toBe(10);
	});

	it("does not overwrite a new prompt with a late cached-session refresh", async () => {
		const store = await freshStore();
		const { pushOptimisticUser } = await import("../src/renderer/src/features/chat/buffers");
		bridge.switchSession.mockResolvedValueOnce(ready("k-b", sessionB.path, { transcript: history("B") }));
		await store.getState().switchSession(sessionB.path);
		let finish!: (page: TranscriptPage) => void;
		bridge.getMessagesPage.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
		bridge.switchSession.mockResolvedValueOnce(ready("k-a2", sessionA.path));
		await store.getState().switchSession(sessionA.path);
		pushOptimisticUser("new prompt", undefined);
		finish({ messages: history("old A"), offset: 0, total: 1, hasMore: false });
		await vi.waitFor(() => expect(store.getState().transcriptRead).toBeUndefined());
		expect(store.getState().items.map((row) => row.text)).toEqual(["cached A", "new prompt"]);
	});

	it("starts the native request immediately and gives the target a paint before mounting a fast reply", async () => {
		const store = await freshStore();
		let paint!: FrameRequestCallback;
		vi.stubGlobal("document", { hidden: false, title: "" });
		vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
			paint = callback;
			return 1;
		});
		vi.stubGlobal("cancelAnimationFrame", () => {});
		bridge.switchSession.mockResolvedValueOnce(ready("k-b", sessionB.path, { transcript: history("B") }));
		const switching = store.getState().switchSession(sessionB.path);
		expect(bridge.switchSession).toHaveBeenCalledWith(sessionB.path, "/w");
		await Promise.resolve();
		store.getState().handleStatus(ready("k-a1", sessionA.path));
		expect(store.getState().opening?.path).toBe(sessionB.path);
		expect(store.getState().items[0]?.text).toBe("cached A");
		paint(0);
		await switching;
		expect(store.getState().items[0]?.text).toBe("B");
		expect(store.getState().opening).toBeNull();
	});

	it("can reselect the outgoing view before its native key has moved", async () => {
		const store = await freshStore();
		let finish!: (reply: PiStatusPayload) => void;
		bridge.switchSession.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
		bridge.switchSession.mockResolvedValueOnce(ready("k-a2", sessionA.path, { transcript: history("current A") }));
		const away = store.getState().switchSession(sessionB.path);
		await store.getState().switchSession(sessionB.path);
		expect(bridge.switchSession).toHaveBeenCalledTimes(1);
		const back = store.getState().switchSession(sessionA.path);
		expect(store.getState().opening?.path).toBe(sessionA.path);
		expect(bridge.switchSession).toHaveBeenCalledTimes(1);
		finish(ready("k-b", sessionB.path, { transcript: history("late B") }));
		await Promise.all([away, back]);
		expect(bridge.switchSession).toHaveBeenCalledTimes(2);
		expect(store.getState().activeSessionKey).toBe("k-a2");
		expect(store.getState().items[0]?.text).toBe("current A");
	});

	it("skips refreshSessions on same-workspace switches between listed sessions", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValueOnce(ready("k-b", "/w/b.jsonl", { transcript: history("B") }));
		await store.getState().switchSession("/w/b.jsonl");
		expect(bridge.listSessions).not.toHaveBeenCalled();

		// Unlisted session triggers refreshSessions.
		bridge.switchSession.mockResolvedValueOnce(ready("k-c", "/w/c.jsonl", { transcript: history("C") }));
		await store.getState().switchSession("/w/c.jsonl");
		expect(bridge.listSessions).toHaveBeenCalledTimes(1);
	});

	it("caches models and thinking levels within TTL and invalidates on restart", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValueOnce(ready("k-b", "/w/b.jsonl", { transcript: history("B") }));
		await store.getState().switchSession("/w/b.jsonl");
		expect(bridge.getAvailableModels).toHaveBeenCalledTimes(1);
		expect(bridge.getAvailableThinkingLevels).toHaveBeenCalledTimes(1);

		bridge.switchSession.mockResolvedValueOnce(ready("k-a2", "/w/a.jsonl", { transcript: history("A") }));
		await store.getState().switchSession("/w/a.jsonl");
		expect(bridge.getAvailableModels).toHaveBeenCalledTimes(1);
		expect(bridge.getAvailableThinkingLevels).toHaveBeenCalledTimes(1);
		expect(bridge.getSessionStats).toHaveBeenCalledTimes(2);

		bridge.start.mockResolvedValueOnce(ready("k-a3", "/w/a.jsonl", { transcript: history("A") }));
		await store.getState().start({ cwd: "/w", sessionPath: "/w/a.jsonl", restart: true });
		expect(bridge.getAvailableModels).toHaveBeenCalledTimes(2);
		expect(bridge.getAvailableThinkingLevels).toHaveBeenCalledTimes(2);
	});

	it("reuses the workspace catalog but reloads Pi levels for a different provider or model", async () => {
		const store = await freshStore();
		const open = async (key: string, path: string, model: ModelSummary, levels: ThinkingLevel[]) => {
			bridge.switchSession.mockResolvedValueOnce(
				ready(key, path, {
					state: sessionState(path, { model }),
					transcript: history(key),
				}),
			);
			bridge.getAvailableThinkingLevels.mockResolvedValueOnce(levels);
			await store.getState().switchSession(path);
			expect(store.getState().thinkingLevels).toEqual(levels);
		};
		const first = modelList[0]!;
		await open("k-b", sessionB.path, first, ["off", "low"]);
		await open("k-a2", sessionA.path, { ...first, id: "other" }, ["minimal", "low", "max"]);
		await open("k-b2", sessionB.path, { ...first, id: "other", provider: "another" }, []);
		expect(bridge.getAvailableModels).toHaveBeenCalledTimes(1);
		expect(bridge.getAvailableThinkingLevels).toHaveBeenCalledTimes(3);
	});

	it("paginates tail transcripts and loads earlier messages on demand or outline jump", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValueOnce(
			ready("k-b", "/w/b.jsonl", {
				transcript: history("tail message"),
				transcriptOffset: 2,
				transcriptTotal: 3,
			}),
		);
		await store.getState().switchSession("/w/b.jsonl");
		expect(store.getState().transcriptOffset).toBe(2);
		expect(store.getState().transcriptTotal).toBe(3);

		bridge.getMessagesPage.mockResolvedValueOnce({
			messages: [
				{ role: "user", content: "earlier 1", timestamp: 1 },
				{ role: "user", content: "earlier 2", timestamp: 2 },
			],
			offset: 0,
			total: 3,
			hasMore: false,
		});
		store.getState().focusTranscriptItem("missing-old-id");
		await vi.waitFor(() => expect(store.getState().transcriptOffset).toBe(0));
		expect(bridge.getMessagesPage).toHaveBeenCalledWith("k-b", 2, 2);
		expect(store.getState().items.map((i) => i.text)).toEqual(["earlier 1", "earlier 2", "tail message"]);
	});
});
