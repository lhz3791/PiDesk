import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
	vi.resetModules();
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
	const { usePiStore } = await import("../src/renderer/src/app/store");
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
		const { forgetSessionKey, forgetSessionPath } = await import("../src/renderer/src/features/chat/buffers");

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
