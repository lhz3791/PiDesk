/**
 * Renderer-side session switching.
 *
 * While another session is open, its process keeps streaming. Those events must
 * not leak into the visible transcript, and they must be replayed when the user
 * switches back so nothing from the background run is lost.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent, PiStatusPayload, SessionStats } from "../src/shared/protocol/types";
import { sessionState } from "./helpers/session";

const summaries = [
	{
		path: "/a.jsonl",
		id: "a",
		cwd: "/w",
		created: "",
		modified: "2024-01-02T00:00:00Z",
		messageCount: 1,
		firstMessage: "hello",
	},
	{
		path: "/b.jsonl",
		id: "b",
		cwd: "/w",
		created: "",
		modified: "2024-01-01T00:00:00Z",
		messageCount: 0,
		firstMessage: "",
	},
];

function ready(key: string, file: string): PiStatusPayload {
	return { status: "ready", sessionKey: key, sessionPath: file, cwd: "/w", state: sessionState(file) };
}

function assistantEnd(key: string, file: string, text: string): Extract<AgentEvent, { type: "message_end" }> {
	return {
		type: "message_end",
		sessionKey: key,
		sessionPath: file,
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			api: "test",
			provider: "test",
			model: "test",
			usage: {
				input: 0,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 1,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: Date.now(),
		},
	};
}

const bridge = {
	start: vi.fn(),
	getProjectTrust: vi.fn(),
	switchSession: vi.fn(),
	newSession: vi.fn(),
	listSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.listSessions.mockResolvedValue(summaries);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getMessages.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.getState.mockResolvedValue(sessionState("/a.jsonl"));
	bridge.getProjectTrust.mockResolvedValue(null);
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

async function freshStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	bridge.getState.mockImplementation(async () =>
		sessionState(store.getState().activeSessionKey === "k-b" ? "/b.jsonl" : "/a.jsonl"),
	);
	store.setState({
		cwd: "/w",
		activeSessionKey: "k-a",
		activePath: "/a.jsonl",
		opening: null,
		status: "ready",
		session: sessionState("/a.jsonl"),
		items: [{ id: "u1", kind: "user", text: "hello", timestamp: 1 }],
		sessions: summaries,
		notices: [],
	});
	return store;
}

describe("live session rows", () => {
	it("folds only this folder's stored processes into the listing", async () => {
		const store = await freshStore();
		// Every open workspace keeps its own processes running in the background.
		bridge.getLiveSessions.mockResolvedValue([
			{ sessionFile: "/w/live.jsonl", sessionId: "live", cwd: "/w", messageCount: 3 },
			// A reserved path with no stored message is not a row: pi writes no file for
			// an untouched session, and the row could never be deleted.
			{ sessionFile: "/w/blank.jsonl", sessionId: "blank", cwd: "/w", messageCount: 0 },
			{ sessionFile: "/other/live.jsonl", sessionId: "other", cwd: "/other", messageCount: 2 },
		]);

		await store.getState().refreshSessions();

		// Neither the other folder's conversation nor the untouched blank is a row here.
		expect(store.getState().sessions.map((entry) => entry.path)).toEqual(["/w/live.jsonl", "/a.jsonl", "/b.jsonl"]);
	});

	it("describes a folded live row from what pi reports", async () => {
		const store = await freshStore();
		// The row only exists until the next listing re-reads the file, but in that
		// window it is on screen: a placeholder count made it read "new session, 0
		// messages, just now", which is exactly what an empty reservation looked like
		// and what the user kept trying to delete.
		bridge.getLiveSessions.mockResolvedValue([
			{ sessionFile: "/w/new.jsonl", sessionId: "new", cwd: "/w", messageCount: 4 },
		]);

		await store.getState().refreshSessions();

		const folded = store.getState().sessions.find((entry) => entry.path === "/w/new.jsonl");
		expect(folded?.messageCount).toBe(4);
	});

	it("keeps a streaming row's running dot after a refresh", async () => {
		const store = await freshStore();
		// A run that started before this view listened has no `agent_start` to fold;
		// the live listing is the only place that says it is still going.
		bridge.getLiveSessions.mockResolvedValue([
			{ sessionFile: "/b.jsonl", sessionId: "b", cwd: "/w", messageCount: 1, isStreaming: true },
		]);

		await store.getState().refreshSessions();

		expect(store.getState().runningSessions["/b.jsonl"]).toBe(true);
	});

	it("does not clear a running dot the live listing already missed", async () => {
		const store = await freshStore();
		store.setState({ runningSessions: { "/b.jsonl": true } });
		// The listing was read before the `agent_start` landed; treating it as the
		// only truth would put the dot out in the middle of the run.
		bridge.getLiveSessions.mockResolvedValue([
			{ sessionFile: "/b.jsonl", sessionId: "b", cwd: "/w", messageCount: 1, isStreaming: false },
		]);

		await store.getState().refreshSessions();

		expect(store.getState().runningSessions["/b.jsonl"]).toBe(true);
	});
});

describe("background sessions", () => {
	it("does not fold a background session's events into the visible transcript", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValue(ready("k-b", "/b.jsonl"));

		await store.getState().switchSession("/b.jsonl");
		expect(store.getState().activeSessionKey).toBe("k-b");
		expect(store.getState().items).toHaveLength(0);

		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "background answer"));
		expect(store.getState().items).toHaveLength(0);
	});

	it("restores the previous transcript and replays background events", async () => {
		const store = await freshStore();
		bridge.switchSession.mockImplementation(async (path: string) =>
			path === "/b.jsonl" ? ready("k-b", "/b.jsonl") : ready("k-a", "/a.jsonl"),
		);

		await store.getState().switchSession("/b.jsonl");
		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "background answer"));

		// The bridge reports B while switching to A (the active key is B at that point).
		bridge.getState.mockImplementation(async () => {
			const active = store.getState().activeSessionKey;
			return sessionState(active === "k-b" ? "/b.jsonl" : "/a.jsonl");
		});
		await store.getState().switchSession("/a.jsonl");

		expect(store.getState().activeSessionKey).toBe("k-a");
		const items = store.getState().items;
		expect(items.map((item) => item.text)).toEqual(["hello", "background answer"]);
	});

	it("shows the stored transcript of a session that is still loading", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValue({
			status: "starting",
			sessionKey: "k-c",
			sessionPath: "/c.jsonl",
			cwd: "/w",
			transcript: [
				{ role: "user", content: [{ type: "text", text: "question" }], timestamp: 1 },
				assistantEnd("k-c", "/c.jsonl", "answer").message,
			],
		} as PiStatusPayload);

		await store.getState().switchSession("/c.jsonl");

		// The file's transcript is on screen; the view did not wait for the load.
		expect(store.getState().activeSessionKey).toBe("k-c");
		expect(store.getState().activePath).toBe("/c.jsonl");
		expect(store.getState().items.map((item) => item.text)).toEqual(["question", "answer"]);
		// Loading: the send waits, and nothing has asked the process for its
		// messages — the answer already carried everything the file holds.
		expect(store.getState().status).toBe("starting");
		expect(store.getState().opening).not.toBeNull();
		expect(bridge.getMessages).not.toHaveBeenCalled();

		// The session's own `ready` status finishes the open with the state pi can
		// only report once the load is done.
		store.getState().handleStatus({
			status: "ready",
			sessionKey: "k-c",
			sessionPath: "/c.jsonl",
			state: sessionState("/c.jsonl"),
		});
		expect(store.getState().status).toBe("ready");
		expect(store.getState().opening).toBeNull();
		expect(store.getState().session?.sessionFile).toBe("/c.jsonl");
		expect(bridge.getSessionStats).toHaveBeenCalled();
	});

	it("keeps events that arrive while the switch request is in flight", async () => {
		const store = await freshStore();
		let release: ((payload: PiStatusPayload) => void) | undefined;
		bridge.switchSession.mockImplementationOnce(
			() =>
				new Promise<PiStatusPayload>((resolve) => {
					release = resolve;
				}),
		);

		const switching = store.getState().switchSession("/b.jsonl");
		// The click already left A's screen, so the event buffers with A's captured
		// view instead of folding live; the round trip must not lose it either way.
		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "just before the switch"));
		release?.(ready("k-b", "/b.jsonl"));
		await switching;

		bridge.switchSession.mockResolvedValue(ready("k-a", "/a.jsonl"));
		await store.getState().switchSession("/a.jsonl");
		expect(store.getState().items.map((item) => item.text)).toEqual(["hello", "just before the switch"]);
	});

	it("closes the inline viewer so the switched-to session has the screen", async () => {
		const store = await freshStore();
		store.setState({ previewPath: "/w/src/a.ts", diffChange: null });
		bridge.switchSession.mockResolvedValue(ready("k-b", "/b.jsonl"));

		await store.getState().switchSession("/b.jsonl");

		expect(store.getState().previewPath).toBeNull();
		expect(store.getState().diffChange).toBeNull();
	});

	it("leaves the viewer open when the switch fails", async () => {
		const store = await freshStore();
		store.setState({ previewPath: "/w/src/a.ts" });
		bridge.switchSession.mockRejectedValueOnce(new Error("no such session"));

		await store.getState().switchSession("/b.jsonl");

		expect(store.getState().previewPath).toBe("/w/src/a.ts");
	});
});

describe("optimistic session switching", () => {
	it("keeps the outgoing conversation in memory while the switch is in flight", async () => {
		const store = await freshStore();
		let answer!: (payload: PiStatusPayload) => void;
		bridge.switchSession.mockImplementationOnce(() => new Promise<PiStatusPayload>((resolve) => (answer = resolve)));

		const switching = store.getState().switchSession("/b.jsonl");
		// The renderer follows the pending path. Incoming events still belong to the old key.
		expect(store.getState().opening).toEqual({ path: "/b.jsonl" });
		expect(store.getState().status).toBe("ready");
		expect(store.getState().items.map((item) => item.text)).toEqual(["hello"]);
		// The left session is still the open one, so its events keep folding in;
		// the answer captures the grown view before the swap, so nothing is lost.
		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "during the wait"));
		expect(store.getState().items.map((item) => item.text)).toEqual(["hello", "during the wait"]);

		answer(ready("k-b", "/b.jsonl"));
		await switching;
		expect(store.getState().activeSessionKey).toBe("k-b");
		expect(store.getState().activePath).toBe("/b.jsonl");
		expect(store.getState().opening).toBeNull();
	});

	it("leaves the conversation in place when the switch fails", async () => {
		const store = await freshStore();
		let fail!: (error: Error) => void;
		bridge.switchSession.mockImplementationOnce(() => new Promise<PiStatusPayload>((_, reject) => (fail = reject)));

		const switching = store.getState().switchSession("/b.jsonl");
		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "during the wait"));
		fail(new Error("no such session"));
		await switching;

		// Nothing was torn down at the click, so a failure only reports: the
		// conversation the user was reading never moved.
		expect(store.getState().activeSessionKey).toBe("k-a");
		expect(store.getState().activePath).toBe("/a.jsonl");
		expect(store.getState().status).toBe("ready");
		expect(store.getState().opening).toBeNull();
		expect(store.getState().items.map((item) => item.text)).toEqual(["hello", "during the wait"]);
	});

	it("keeps the screen on the open session when the answer is an error", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValueOnce({
			status: "error",
			message: "cannot open",
			sessionKey: "k-b",
			sessionPath: "/b.jsonl",
			cwd: "/w",
		} as PiStatusPayload);

		await store.getState().switchSession("/b.jsonl");

		expect(store.getState().activeSessionKey).toBe("k-a");
		expect(store.getState().activePath).toBe("/a.jsonl");
		expect(store.getState().status).toBe("error");
		expect(store.getState().opening).toBeNull();
	});

	it("holds the open until the loading session reports its state", async () => {
		const store = await freshStore();
		// A session that is still loading answers before pi can describe it. The
		// row is already lit by the answer, and the open must stay pending: a
		// probed state would describe the session the process is leaving.
		bridge.switchSession.mockResolvedValueOnce({
			status: "starting",
			sessionKey: "k-b",
			sessionPath: "/b.jsonl",
			cwd: "/w",
			transcript: [],
		} as PiStatusPayload);

		await store.getState().switchSession("/b.jsonl");
		expect(store.getState().opening).not.toBeNull();
		expect(store.getState().status).toBe("starting");
		expect(store.getState().activePath).toBe("/b.jsonl");
		// pi is not asked for a state while it loads.
		expect(bridge.getState).not.toHaveBeenCalled();

		store.getState().handleStatus({
			status: "ready",
			sessionKey: "k-b",
			sessionPath: "/b.jsonl",
			state: sessionState("/b.jsonl"),
		});
		expect(store.getState().opening).toBeNull();
		expect(store.getState().session?.sessionFile).toBe("/b.jsonl");
	});
});

/**
 * Background completion is a separate signal from background work.
 *
 * The sidebar shows an amber dot while any session runs, but a background run
 * that settles needs its own mark: the user has not seen the answer yet. The mark
 * survives switching between other sessions and disappears only when the user
 * opens the row (or that session starts a new run).
 */
describe("background completion marks", () => {
	const settled = (key: string, file: string, aborted = false): AgentEvent => ({
		type: "agent_settled",
		sessionKey: key,
		sessionPath: file,
		aborted,
	});

	it("marks a background run that settled on its own", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValue(ready("k-b", "/b.jsonl"));
		await store.getState().switchSession("/b.jsonl");

		store.getState().handleEvent(settled("k-a", "/a.jsonl"));
		expect(store.getState().finishedSessions["/a.jsonl"]).toBe(true);
		expect(store.getState().runningSessions["/a.jsonl"]).toBe(false);
	});

	it("leaves no mark for an aborted run or for the open session", async () => {
		const store = await freshStore();

		store.getState().handleEvent(settled("k-a", "/a.jsonl", true));
		expect(store.getState().finishedSessions["/a.jsonl"]).toBeUndefined();

		// A settles while on screen: its transcript already shows the result.
		store.getState().handleEvent(settled("k-a", "/a.jsonl"));
		expect(store.getState().finishedSessions["/a.jsonl"]).toBeUndefined();
	});

	it("clears the mark when the row is opened or the session runs again", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValue(ready("k-a", "/a.jsonl"));
		// B is the session on screen; A finishes in the background.
		store.setState({ activeSessionKey: "k-b", activePath: "/b.jsonl", session: sessionState("/b.jsonl") });
		store.getState().handleEvent(settled("k-a", "/a.jsonl"));
		expect(store.getState().finishedSessions["/a.jsonl"]).toBe(true);

		await store.getState().switchSession("/a.jsonl");
		expect(store.getState().finishedSessions["/a.jsonl"]).toBeUndefined();

		// B still carries a mark from before it runs again; the new run drops it.
		store.getState().handleEvent(settled("k-b", "/b.jsonl"));
		expect(store.getState().finishedSessions["/b.jsonl"]).toBe(true);
		store.getState().handleEvent({ type: "agent_start", sessionKey: "k-b", sessionPath: "/b.jsonl" } as AgentEvent);
		expect(store.getState().finishedSessions["/b.jsonl"]).toBeUndefined();
	});
});

/**
 * The sidebar colours a running row by speed, including rows whose transcript is
 * not on screen: their buffered deltas are measured without being rendered.
 */
describe("background speed for the sidebar", () => {
	it("measures a background run's rate and drops it when the run settles", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValue(ready("k-b", "/b.jsonl"));
		await store.getState().switchSession("/b.jsonl");

		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
		store.getState().handleEvent({
			type: "message_start",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			message: { role: "assistant", content: [], timestamp: now },
		} as unknown as AgentEvent);
		now = 2_000;
		store.getState().handleEvent({
			type: "message_update",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(350) },
		} as AgentEvent);
		now = 4_000;
		store.getState().handleEvent({
			type: "message_update",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(350) },
		} as AgentEvent);

		// As in the active view, the first batch anchors the window. Only the next 100 tokens span it.
		expect(store.getState().sessionRates["/a.jsonl"]).toBeCloseTo(50, 5);
		store.getState().handleEvent(
			{
				type: "message_update",
				sessionKey: "k-a",
				sessionPath: "/a.jsonl",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(14000) },
			} as AgentEvent,
			5000,
		);
		expect(store.getState().sessionRates["/a.jsonl"]).toBe(50);

		store.getState().handleEvent({ type: "agent_settled", sessionKey: "k-a", sessionPath: "/a.jsonl" } as AgentEvent);
		expect(store.getState().sessionRates["/a.jsonl"]).toBeUndefined();
		spy.mockRestore();
	});
});

/**
 * Throughput is per session.
 *
 * Every process streams on its own clock, and the renderer only folds the events
 * of the session on screen. The rate shown must therefore describe that session's
 * own generation, even for the part of a run that happened while another session
 * was on screen: the replay of those buffered events carries their arrival times
 * instead of measuring everything the user missed in one instant.
 */
describe("throughput of concurrent sessions", () => {
	function assistantStart(key: string, file: string): AgentEvent {
		return {
			type: "message_start",
			sessionKey: key,
			sessionPath: file,
			message: { role: "assistant", content: [], timestamp: Date.now() },
		} as unknown as AgentEvent;
	}

	function delta(key: string, file: string, chars: number): AgentEvent {
		return {
			type: "message_update",
			sessionKey: key,
			sessionPath: file,
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(chars) },
		} as AgentEvent;
	}

	it("does not let another running session's output reach the open session's rate", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start", sessionKey: "k-a", sessionPath: "/a.jsonl" } as AgentEvent);
		store.getState().handleEvent(assistantStart("k-a", "/a.jsonl"));
		store.getState().handleEvent(delta("k-a", "/a.jsonl", 350));
		now = 3_000;
		store.getState().handleEvent(delta("k-a", "/a.jsonl", 350));
		expect(store.getState().liveRate).toBe(50);

		// A second process streams at a far higher rate while the first one is on
		// screen. Its tokens belong to that process only.
		now = 4_000;
		store.getState().handleEvent(delta("k-b", "/b.jsonl", 3_500));
		now = 6_000;
		store.getState().handleEvent(delta("k-b", "/b.jsonl", 3_500));
		expect(store.getState().liveRate).toBe(50);

		spy.mockRestore();
	});

	it("measures a background run on its own timeline instead of the replay instant", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
		bridge.switchSession.mockImplementation(async (path: string) =>
			path === "/b.jsonl" ? ready("k-b", "/b.jsonl") : ready("k-a", "/a.jsonl"),
		);

		// The user leaves A after it started a message; A keeps generating while B is
		// on screen. 1000 tokens every 2 s is 500 tok/s on A's own clock.
		await store.getState().switchSession("/b.jsonl");
		now = 3_000;
		store.getState().handleEvent(assistantStart("k-a", "/a.jsonl"));
		now = 4_000;
		store.getState().handleEvent(delta("k-a", "/a.jsonl", 3_500));
		now = 6_000;
		store.getState().handleEvent(delta("k-a", "/a.jsonl", 3_500));
		// Nothing of that run leaked into the session on screen.
		expect(store.getState().liveRate).toBeUndefined();

		await store.getState().switchSession("/a.jsonl");
		// The 1 s wait for A's first token and the two 2 s windows of its generation,
		// not the instant at which the buffered events were replayed.
		expect(store.getState().ttft).toBe(1_000);
		expect(store.getState().liveRate).toBe(500);

		// New output after the switch is measured against A's own last sample.
		now = 7_000;
		store.getState().handleEvent(delta("k-a", "/a.jsonl", 350));
		expect(store.getState().liveRate).toBeCloseTo(0.4 * 500 + 0.6 * 100, 5);

		spy.mockRestore();
	});
});

/**
 * The sidebar count and the context gauge describe pi's session, not the
 * transcript the renderer folded, so both have to follow pi while a run is still
 * going instead of jumping only when it settles.
 */
describe("live session counters", () => {
	const stats = (tokens: number): SessionStats => ({
		sessionFile: "/a.jsonl",
		sessionId: "a",
		userMessages: 1,
		assistantMessages: 1,
		toolCalls: 0,
		totalMessages: 2,
		tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		cost: 0,
		contextUsage: { tokens, contextWindow: 100_000, percent: tokens / 1000 },
	});

	const countOf = (store: Awaited<ReturnType<typeof freshStore>>, path: string) =>
		store.getState().sessions.find((entry) => entry.path === path)?.messageCount;

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it("moves a background row's count when pi saves a message", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValue(ready("k-b", "/b.jsonl"));
		await store.getState().switchSession("/b.jsonl");
		bridge.getSessionStats.mockClear();
		expect(countOf(store, "/a.jsonl")).toBe(1);

		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "background answer"));

		expect(countOf(store, "/a.jsonl")).toBe(2);
		// Still only a sidebar reading: the transcript on screen is B's.
		expect(store.getState().items).toHaveLength(0);
		// Statistics describe the open session, which did not save anything.
		expect(bridge.getSessionStats).not.toHaveBeenCalled();
	});

	it("counts only the messages the session listing counts", async () => {
		const store = await freshStore();
		store.getState().handleEvent({
			type: "message_end",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			message: { role: "system", content: "prompt", timestamp: 1 },
		});
		store.getState().handleEvent({
			type: "message_end",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			message: { role: "custom", customType: "note", content: "x", display: true, timestamp: 1 },
		});
		// System and custom messages are not plain message entries in the file.
		expect(countOf(store, "/a.jsonl")).toBe(1);

		store.getState().handleEvent({
			type: "message_end",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			message: { role: "toolResult", toolCallId: "t1", toolName: "read", content: [], isError: false, timestamp: 1 },
		});
		expect(countOf(store, "/a.jsonl")).toBe(2);
	});

	it("does not count a replayed background message twice", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValue(ready("k-b", "/b.jsonl"));
		await store.getState().switchSession("/b.jsonl");

		// A saves a message while B is on screen, then the listing catches up.
		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "background answer"));
		bridge.listSessions.mockResolvedValue([{ ...summaries[0], messageCount: 2 }, summaries[1]]);

		bridge.switchSession.mockResolvedValue(ready("k-a", "/a.jsonl"));
		await store.getState().switchSession("/a.jsonl");

		// The replayed message_end describes the message the listing already holds.
		expect(countOf(store, "/a.jsonl")).toBe(2);
	});

	it("re-reads the context reading when the open session saves a message", async () => {
		const store = await freshStore();
		bridge.getSessionStats.mockResolvedValue(stats(4_200));

		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "first answer"));
		await vi.advanceTimersByTimeAsync(0);

		expect(bridge.getSessionStats).toHaveBeenCalledTimes(1);
		expect(store.getState().stats?.contextUsage?.tokens).toBe(4_200);
	});

	it("coalesces a tool-heavy turn's context reads into one trailing probe", async () => {
		const store = await freshStore();
		bridge.getSessionStats.mockResolvedValue(stats(4_200));

		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "first answer"));
		await vi.advanceTimersByTimeAsync(0);
		expect(bridge.getSessionStats).toHaveBeenCalledTimes(1);

		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "second answer"));
		store.getState().handleEvent(assistantEnd("k-a", "/a.jsonl", "third answer"));
		expect(bridge.getSessionStats).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1000);
		expect(bridge.getSessionStats).toHaveBeenCalledTimes(2);
	});
});

/**
 * A long background run replays in slices, not in one synchronous loop.
 *
 * A session that streamed for a while can hold thousands of buffered events;
 * folding them at once froze the frame for the whole replay. The slices must
 * keep the run's order: live output that arrives mid-replay belongs behind the
 * buffered events it postdates.
 */
describe("chunked replay", () => {
	function assistantStart(key: string, file: string): AgentEvent {
		return {
			type: "message_start",
			sessionKey: key,
			sessionPath: file,
			message: { role: "assistant", content: [], timestamp: Date.now() },
		} as unknown as AgentEvent;
	}

	function delta(key: string, file: string, text: string): AgentEvent {
		return {
			type: "message_update",
			sessionKey: key,
			sessionPath: file,
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
		} as AgentEvent;
	}

	const bothWays = () =>
		bridge.switchSession.mockImplementation(async (path: string) =>
			path === "/b.jsonl" ? ready("k-b", "/b.jsonl") : ready("k-a", "/a.jsonl"),
		);

	it("combines same-tick replay writes without moving the first or last token", async () => {
		const store = await freshStore();
		bothWays();
		await store.getState().switchSession("/b.jsonl");
		store.getState().handleEvent(assistantStart("k-a", "/a.jsonl"), 100);
		for (let i = 0; i < 120; i++) store.getState().handleEvent(delta("k-a", "/a.jsonl", "a"), 200);
		store.getState().handleEvent(delta("k-a", "/a.jsonl", "tail"), 1500);
		const updates: string[] = [];
		const unsubscribe = store.subscribe((state, previous) => {
			if (state.streaming?.text && state.streaming.text !== previous.streaming?.text)
				updates.push(state.streaming.text);
		});
		await store.getState().switchSession("/a.jsonl");
		unsubscribe();
		expect(updates).toEqual(["a", "a".repeat(120), "a".repeat(120) + "tail"]);
		expect(store.getState().firstTokenAt).toBe(200);
		expect(store.getState().lastTokenAt).toBe(1500);
	});

	it("folds a large buffer in slices and keeps live output behind the replay", async () => {
		const store = await freshStore();
		bothWays();

		await store.getState().switchSession("/b.jsonl");
		store.getState().handleEvent(assistantStart("k-a", "/a.jsonl"));
		for (let i = 0; i < 5_000; i += 1) store.getState().handleEvent(delta("k-a", "/a.jsonl", "a"));

		await store.getState().switchSession("/a.jsonl");
		// The switch resolved after one slice, not after the whole buffer folded:
		// the promise resolving must never mean the frame waited for the replay.
		expect(store.getState().streaming?.text).toBe("a".repeat(499));

		// A live delta for the session being replayed queues behind the buffer…
		store.getState().handleEvent(delta("k-a", "/a.jsonl", "b"));
		expect(store.getState().streaming?.text).toBe("a".repeat(499));

		// …and the whole run lands in order once the slices finish.
		await vi.waitFor(() => expect(store.getState().streaming?.text).toBe("a".repeat(5_000) + "b"));
		expect(store.getState().opening).toBeNull();
	});

	it("puts a replay's unfolded rest back in front when the user moves on mid-replay", async () => {
		const store = await freshStore();
		bothWays();

		await store.getState().switchSession("/b.jsonl");
		store.getState().handleEvent(assistantStart("k-a", "/a.jsonl"));
		for (let i = 0; i < 5_000; i += 1) store.getState().handleEvent(delta("k-a", "/a.jsonl", "a"));

		// Back to A for one slice, then away again before the rest folds.
		await store.getState().switchSession("/a.jsonl");
		await store.getState().switchSession("/b.jsonl");

		// More background output after the move is newer than the replay's rest.
		store.getState().handleEvent(delta("k-a", "/a.jsonl", "c"));

		await store.getState().switchSession("/a.jsonl");
		await vi.waitFor(() => expect(store.getState().streaming?.text).toBe("a".repeat(5_000) + "c"));
	});
});

describe("snapshot budget", () => {
	it.each([true, false])("evicts a large idle history but protects a pending queue (%s)", async (queued) => {
		const store = await freshStore();
		bridge.switchSession.mockImplementation(async (path: string) => ready(`k-${path.charAt(1)}`, path));
		store.setState({
			items: [{ id: "big", kind: "assistant", timestamp: 1, text: "x".repeat(4_200_000) }],
			queue: { steering: [], followUp: queued ? ["pending"] : [] },
		});
		await store.getState().switchSession("/b.jsonl");
		bridge.getMessages.mockClear();
		await store.getState().switchSession("/a.jsonl");
		expect(bridge.getMessages).toHaveBeenCalledTimes(queued ? 0 : 1);
		if (queued) expect(store.getState().items[0]?.id).toBe("big");
	});

	it("drops the least recently used snapshot and re-reads that session from pi", async () => {
		const store = await freshStore();
		// A neutral session file, so no switch target collides with the open one's
		// path (a switch to the file pi already has open is a no-op).
		bridge.getState.mockImplementation(async () => sessionState("/x.jsonl"));
		bridge.switchSession.mockImplementation(async (path: string) => ready(`k-${path.charAt(1)}`, path));
		bridge.getMessages.mockImplementation(async () => [
			{ role: "user", content: `read:${store.getState().activeSessionKey}`, timestamp: 1 },
		]);

		// Nine switches capture k-a (the starting session) plus k-b..k-j; the budget
		// keeps eight, so along the way the oldest — k-a, then k-b — fall out.
		for (const letter of ["b", "c", "d", "e", "f", "g", "h", "i", "j"]) {
			await store.getState().switchSession(`/${letter}.jsonl`);
		}

		// A session still inside the budget restores from its snapshot: no re-read.
		bridge.getMessages.mockClear();
		await store.getState().switchSession("/e.jsonl");
		expect(bridge.getMessages).not.toHaveBeenCalled();
		expect(store.getState().items.map((item) => item.text)).toEqual(["read:k-e"]);

		// The evicted oldest one has no snapshot left, so its transcript comes
		// back from pi itself.
		await store.getState().switchSession("/a.jsonl");
		expect(bridge.getMessages).toHaveBeenCalledTimes(1);
		expect(store.getState().items.map((item) => item.text)).toEqual(["read:k-a"]);
	});
});

describe("superseded start failure", () => {
	it("ignores a stale start rejection after a newer session switch", async () => {
		const store = await freshStore();
		let failStart!: (error: Error) => void;
		bridge.start.mockImplementationOnce(() => new Promise<PiStatusPayload>((_, reject) => (failStart = reject)));
		bridge.switchSession.mockResolvedValueOnce(ready("k-b", "/b.jsonl"));

		const starting = store.getState().start({ cwd: "/w", sessionPath: "/old.jsonl" });
		await store.getState().switchSession("/b.jsonl");
		failStart(new Error("Session switch superseded"));
		await starting;

		expect(store.getState().activeSessionKey).toBe("k-b");
		expect(store.getState().activePath).toBe("/b.jsonl");
		expect(store.getState().status).toBe("ready");
		expect(store.getState().notices).toEqual([]);
	});
});

describe("friendly status error formatting", () => {
	it("keeps the active session usable and shows one toast while PiDesk retains a Codex thread", async () => {
		const store = await freshStore();
		bridge.switchSession.mockRejectedValue(new Error("Codex thread retained by PiDesk"));
		await store.getState().switchSession("acp://codex/design");
		await store.getState().switchSession("acp://codex/design");
		const state = store.getState();
		expect(state.status).toBe("ready");
		expect(state.activeSessionKey).toBe("k-a");
		expect(state.opening).toBeNull();
		expect(state.notices).toHaveLength(1);
		expect(state.notices[0]?.detail).toContain("PiDesk is still holding this Codex session");
	});

	it("formats Codex writer-lock and OpenCode missing-session errors without leaking raw internals", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValueOnce({
			status: "error",
			message: "thread 01a29dde-9ed3-7150-829b-070b20a7444d already has an active writer",
		} as PiStatusPayload);
		await store.getState().switchSession("acp://codex/01a29dde-9ed3-7150-829b-070b20a7444d");
		expect(store.getState().status).toBe("error");
		expect(store.getState().statusMessage).toBe("This Codex session is in use by another process");
		expect(store.getState().statusStderr).not.toContain("already has an active writer");
		expect(store.getState().statusStderr).not.toContain("01a29dde");
		expect(store.getState().notices.at(-1)?.message).toBe("This Codex session is in use by another process");

		bridge.switchSession.mockResolvedValueOnce({
			status: "error",
			message: "Invalid params: session not found: ses_123",
		} as PiStatusPayload);
		await store.getState().switchSession("acp://opencode/ses_123");
		expect(store.getState().status).toBe("error");
		expect(store.getState().statusMessage).toBe("This session no longer exists");
		expect(store.getState().statusStderr).not.toContain("Invalid params");
		expect(store.getState().statusStderr).not.toContain("ses_123");

		// applyStatusUpdate formats errors too and suppresses benign superseded cancellations.
		store.getState().handleStatus({
			status: "error",
			sessionKey: "k-a",
			message: "Invalid params: session not found: ses_456",
		});
		expect(store.getState().statusMessage).toBe("This session no longer exists");
		expect(store.getState().statusStderr).not.toContain("ses_456");

		store.getState().handleStatus({
			status: "ready",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			state: sessionState("/a.jsonl"),
		});
		const noticeCountBefore = store.getState().notices.length;
		store.getState().handleStatus({
			status: "error",
			sessionKey: "k-a",
			message: "Session switch superseded",
		});
		expect(store.getState().status).toBe("ready");
		expect(store.getState().notices).toHaveLength(noticeCountBefore);
	});

	it("keeps ordinary error messages intact while stripping ANSI codes", async () => {
		const store = await freshStore();
		bridge.switchSession.mockResolvedValueOnce({
			status: "error",
			message: "\u001b[31mcannot open\u001b[0m",
		} as PiStatusPayload);
		await store.getState().switchSession("/b.jsonl");
		expect(store.getState().status).toBe("error");
		expect(store.getState().statusMessage).toBe("cannot open");
	});
});
