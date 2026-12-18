/**
 * Selection-model tests for the sidebar's batch delete flow.
 *
 * The store talks to `window.pi`, so the bridge is stubbed and only the
 * selection/confirmation logic is exercised.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@shared/protocol/types", async () => {
	const actual = await vi.importActual<typeof import("../src/shared/protocol/types")>("@shared/protocol/types");
	return actual;
});

const sessions = [
	{
		path: "/s/a.jsonl",
		id: "a",
		cwd: "/w",
		created: "",
		modified: "2024-01-04T00:00:00Z",
		messageCount: 1,
		firstMessage: "a",
	},
	{
		path: "/s/b.jsonl",
		id: "b",
		cwd: "/w",
		created: "",
		modified: "2024-01-03T00:00:00Z",
		messageCount: 2,
		firstMessage: "b",
	},
	{
		path: "/s/c.jsonl",
		id: "c",
		cwd: "/w",
		created: "",
		modified: "2024-01-02T00:00:00Z",
		messageCount: 3,
		firstMessage: "c",
	},
	{
		path: "/s/d.jsonl",
		id: "d",
		cwd: "/w",
		created: "",
		modified: "2024-01-01T00:00:00Z",
		messageCount: 4,
		firstMessage: "d",
	},
];

const deleteSessions = vi.fn(async (paths: string[]) => {
	for (const path of paths) archivedPaths.delete(path);
	return {
		deleted: paths,
		failed: [],
		movedToTrash: paths.length,
		permanentlyDeleted: 0,
	};
});

const archivedPaths = new Set<string>();

const archiveSessions = vi.fn(async (paths: string[]) => {
	for (const path of paths) archivedPaths.add(path);
	return { moved: paths, failed: [] };
});

const restoreSessions = vi.fn(async (paths: string[]) => {
	const moved = paths.filter((path) => archivedPaths.delete(path));
	return {
		moved,
		failed: paths
			.filter((path) => !moved.includes(path))
			.map((path) => ({ path, error: "This session is not archived" })),
	};
});

const listSessions = vi.fn(async () => sessions.filter((entry) => !archivedPaths.has(entry.path)));
const listArchivedSessions = vi.fn(async () => sessions.filter((entry) => archivedPaths.has(entry.path)));

beforeEach(() => {
	deleteSessions.mockClear();
	archiveSessions.mockClear();
	restoreSessions.mockClear();
	archivedPaths.clear();
	(globalThis as unknown as { window: unknown }).window = {
		pi: {
			deleteSessions,
			archiveSessions,
			restoreSessions,
			listSessions,
			listArchivedSessions,
			getLiveSession: vi.fn(async () => undefined),
			newSession: vi.fn(async () => ({
				status: "ready",
				sessionKey: "k-new",
				sessionPath: "/s/new.jsonl",
				cwd: "/w",
				state: {
					sessionId: "new",
					sessionFile: "/s/new.jsonl",
					thinkingLevel: "off",
					isStreaming: false,
					isCompacting: false,
					autoCompactionEnabled: true,
					messageCount: 0,
					pendingMessageCount: 0,
				},
			})),
			getState: vi.fn(async () => ({
				sessionId: "new",
				thinkingLevel: "off",
				isStreaming: false,
				isCompacting: false,
				autoCompactionEnabled: true,
				messageCount: 0,
				pendingMessageCount: 0,
			})),
			getAvailableModels: vi.fn(async () => []),
			getAvailableThinkingLevels: vi.fn(async () => []),
			getSessionStats: vi.fn(async () => null),
			getMessages: vi.fn(async () => []),
		},
	};
});

async function freshStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	// Notices are translated; pin the language so the copy is deterministic.
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	store.setState({
		sessions,
		archivedSessions: [],
		archiveOpen: false,
		activePath: "/s/b.jsonl",
		session: { sessionId: "b", sessionFile: "/s/b.jsonl", thinkingLevel: "off" } as never,
		selection: null,
		selectionAnchor: null,
		deletingSessions: false,
		archivingSessions: false,
		notices: [],
	});
	return store;
}

describe("selection mode", () => {
	it("starts empty and enters selection mode", async () => {
		const store = await freshStore();
		expect(store.getState().selection).toBeNull();

		store.getState().beginSelection();
		expect(store.getState().selection).toEqual([]);
	});

	it("toggles rows on and off", async () => {
		const store = await freshStore();
		store.getState().beginSelection();
		store.getState().toggleSelection("/s/a.jsonl");
		expect(store.getState().selection).toEqual(["/s/a.jsonl"]);

		store.getState().toggleSelection("/s/c.jsonl");
		expect(store.getState().selection).toEqual(["/s/a.jsonl", "/s/c.jsonl"]);

		store.getState().toggleSelection("/s/a.jsonl");
		expect(store.getState().selection).toEqual(["/s/c.jsonl"]);
	});

	it("selects a contiguous range with shift-click", async () => {
		const store = await freshStore();
		store.getState().beginSelection();
		store.getState().toggleSelection("/s/a.jsonl");
		// shift-click downward from a to c
		store.getState().toggleSelection("/s/c.jsonl", { range: true });
		expect(store.getState().selection).toEqual(["/s/a.jsonl", "/s/b.jsonl", "/s/c.jsonl"]);

		// shift-click upward from the new anchor (c) to a keeps the same set
		store.getState().toggleSelection("/s/a.jsonl", { range: true });
		expect(store.getState().selection).toEqual(["/s/a.jsonl", "/s/b.jsonl", "/s/c.jsonl"]);
	});

	it("selects every session, including the open one", async () => {
		const store = await freshStore();
		store.getState().beginSelection();
		store.getState().selectAllSessions();
		// The open session is closed first when it is deleted, so it is selectable.
		expect(store.getState().selection).toEqual(["/s/a.jsonl", "/s/b.jsonl", "/s/c.jsonl", "/s/d.jsonl"]);
	});

	it("clears the selection when everything is already selected", async () => {
		const store = await freshStore();
		store.getState().beginSelection();
		store.getState().selectAllSessions();
		store.getState().selectAllSessions();
		expect(store.getState().selection).toEqual([]);
	});

	it("leaves selection mode on cancel", async () => {
		const store = await freshStore();
		store.getState().beginSelection("/s/a.jsonl");
		expect(store.getState().selection).toEqual(["/s/a.jsonl"]);
		store.getState().cancelSelection();
		expect(store.getState().selection).toBeNull();
		expect(store.getState().selectionAnchor).toBeNull();
	});
});

describe("deletion", () => {
	it("deletes the selection immediately, without a confirmation step", async () => {
		const store = await freshStore();
		store.getState().beginSelection();
		store.getState().toggleSelection("/s/a.jsonl");
		await store.getState().deleteSelected();

		expect(deleteSessions).toHaveBeenCalledWith(["/s/a.jsonl"]);
	});

	it("deletes a single row from its menu immediately", async () => {
		const store = await freshStore();
		await store.getState().deleteOne("/s/d.jsonl");
		expect(deleteSessions).toHaveBeenCalledWith(["/s/d.jsonl"]);
	});

	it("drops deleted rows and leaves selection mode", async () => {
		const store = await freshStore();
		store.getState().beginSelection();
		store.getState().toggleSelection("/s/a.jsonl");
		store.getState().toggleSelection("/s/c.jsonl");
		await store.getState().deleteSelected();

		expect(store.getState().sessions.map((entry) => entry.path)).toEqual(["/s/b.jsonl", "/s/d.jsonl"]);
		expect(store.getState().selection).toBeNull();
	});

	it("closes the open session before deleting it", async () => {
		const store = await freshStore();
		// /s/b.jsonl is the open session in these fixtures.
		await store.getState().deleteOne("/s/b.jsonl");

		expect((window as unknown as { pi: { newSession: () => Promise<void> } }).pi.newSession).toHaveBeenCalled();
		expect(deleteSessions).toHaveBeenCalledWith(["/s/b.jsonl"]);
	});

	it("does not close the open session when it is not a target", async () => {
		const store = await freshStore();
		await store.getState().deleteOne("/s/a.jsonl");

		expect((window as unknown as { pi: { newSession: () => Promise<void> } }).pi.newSession).not.toHaveBeenCalled();
	});

	it("includes the open session in select-all", async () => {
		const store = await freshStore();
		store.getState().beginSelection();
		store.getState().selectAllSessions();
		expect(store.getState().selection).toEqual(sessions.map((entry) => entry.path));
	});

	it("reports trash vs permanent deletion in the notice", async () => {
		const store = await freshStore();
		await store.getState().deleteOne("/s/a.jsonl");
		const notice = store.getState().notices.at(-1);
		expect(notice?.message).toMatch(/Deleted 1 session/);
		expect(notice?.detail).toMatch(/moved to trash/);
	});
});

describe("archiving", () => {
	it("archives the selected rows and leaves selection mode", async () => {
		const store = await freshStore();
		// A known workspace lets the batch finish with the refresh the app does.
		store.setState({ cwd: "/w" });
		store.getState().beginSelection();
		store.getState().toggleSelection("/s/a.jsonl");
		store.getState().toggleSelection("/s/c.jsonl");
		await store.getState().archiveSelected();

		expect(archiveSessions).toHaveBeenCalledWith(["/s/a.jsonl", "/s/c.jsonl"]);
		expect(store.getState().sessions.map((entry) => entry.path)).toEqual(["/s/b.jsonl", "/s/d.jsonl"]);
		expect(store.getState().archivedSessions.map((entry) => entry.path)).toEqual(["/s/a.jsonl", "/s/c.jsonl"]);
		expect(store.getState().selection).toBeNull();
		expect(store.getState().notices.at(-1)?.message).toMatch(/Archived 2 sessions/);
	});

	it("archives one row from its menu", async () => {
		const store = await freshStore();
		await store.getState().archiveOne("/s/d.jsonl");

		expect(archiveSessions).toHaveBeenCalledWith(["/s/d.jsonl"]);
		expect(store.getState().sessions.map((entry) => entry.path)).toEqual(["/s/a.jsonl", "/s/b.jsonl", "/s/c.jsonl"]);
	});

	it("closes the open session before archiving it", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		store.getState().beginSelection();
		store.getState().selectAllSessions();
		await store.getState().archiveSelected();

		// /s/b.jsonl is the open session: pi has to let go of the file before the
		// move, so archiving starts a fresh session first, exactly like a delete.
		expect((window as unknown as { pi: { newSession: () => Promise<void> } }).pi.newSession).toHaveBeenCalled();
		expect(archiveSessions).toHaveBeenCalledWith(sessions.map((entry) => entry.path));
		expect(store.getState().sessions).toEqual([]);
		expect(store.getState().archivedSessions.map((entry) => entry.path)).toEqual(sessions.map((entry) => entry.path));
		expect(store.getState().selection).toBeNull();
	});

	it("opens the archive view and leaves selection mode", async () => {
		const store = await freshStore();
		store.getState().beginSelection("/s/a.jsonl");
		store.getState().openArchive();

		expect(store.getState().archiveOpen).toBe(true);
		expect(store.getState().selection).toBeNull();

		store.getState().closeArchive();
		expect(store.getState().archiveOpen).toBe(false);
	});

	it("keeps the archive tab while selecting its rows", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		await store.getState().archiveOne("/s/a.jsonl");
		await store.getState().archiveOne("/s/c.jsonl");
		store.getState().openArchive();

		store.getState().beginSelection();
		expect(store.getState().archiveOpen).toBe(true);

		store.getState().selectAllSessions();
		// Select-all follows the visible tab, so only archived paths are marked.
		expect(store.getState().selection).toEqual(["/s/a.jsonl", "/s/c.jsonl"]);

		store.getState().cancelSelection();
		store.getState().beginSelection("/s/a.jsonl");
		store.getState().toggleSelection("/s/c.jsonl", { range: true });
		// Shift-click spans the archived order, not the live list's.
		expect(store.getState().selection).toEqual(["/s/a.jsonl", "/s/c.jsonl"]);
	});
});

describe("deleting archived sessions", () => {
	// Archiving is not a one-way trip: an archived row is addressable exactly like
	// a live one, from its own menu and from a batch selection.
	it("deletes one archived row from its menu", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		await store.getState().archiveOne("/s/a.jsonl");
		store.getState().openArchive();

		await store.getState().deleteOne("/s/a.jsonl");

		expect(deleteSessions).toHaveBeenCalledWith(["/s/a.jsonl"]);
		expect(store.getState().archivedSessions).toEqual([]);
	});

	it("deletes the selected archived rows in one batch", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		await store.getState().archiveOne("/s/a.jsonl");
		await store.getState().archiveOne("/s/c.jsonl");
		store.getState().openArchive();
		store.getState().beginSelection();
		store.getState().selectAllSessions();

		await store.getState().deleteSelected();

		expect(deleteSessions).toHaveBeenCalledWith(["/s/a.jsonl", "/s/c.jsonl"]);
		expect(store.getState().archivedSessions).toEqual([]);
		expect(store.getState().selection).toBeNull();
	});
});

describe("restoring archived sessions", () => {
	it("restores one row and puts it back in the list", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		await store.getState().archiveOne("/s/a.jsonl");
		expect(store.getState().archivedSessions).toHaveLength(1);

		await store.getState().restoreOne("/s/a.jsonl");

		expect(restoreSessions).toHaveBeenCalledWith(["/s/a.jsonl"]);
		expect(store.getState().archivedSessions).toEqual([]);
		expect(store.getState().sessions.map((entry) => entry.path)).toEqual([
			"/s/a.jsonl",
			"/s/b.jsonl",
			"/s/c.jsonl",
			"/s/d.jsonl",
		]);
		expect(store.getState().notices.at(-1)?.message).toMatch(/Restored 1 session/);
	});

	it("restores the selected rows in one call and leaves selection mode", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		await store.getState().archiveOne("/s/a.jsonl");
		await store.getState().archiveOne("/s/c.jsonl");
		store.getState().openArchive();
		store.getState().beginSelection();
		store.getState().selectAllSessions();

		await store.getState().restoreSelected();

		expect(restoreSessions).toHaveBeenLastCalledWith(["/s/a.jsonl", "/s/c.jsonl"]);
		expect(store.getState().archivedSessions).toEqual([]);
		expect(store.getState().sessions).toHaveLength(4);
		expect(store.getState().selection).toBeNull();
	});
});

describe("live throughput from the event stream", () => {
	it("measures tok/s from streamed text, since usage only arrives at the end", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		expect(store.getState().liveRate).toBeUndefined();

		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		// 35 chars ~= 10 tokens at pi's 3.5 chars/token estimate.
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(35) },
		} as never);
		// The first sample only anchors the measurement.
		expect(store.getState().liveRate).toBeUndefined();

		now = 3_000;
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "b".repeat(350) },
		} as never);
		// The first update anchored 10 tokens at t=1000; 385 chars -> 110 tokens two
		// seconds later is 50 tok/s. The wait before that first token is TTFT, not rate.
		expect(store.getState().liveRate).toBe(50);
		expect(store.getState().ttft).toBe(0);

		// A new assistant message starts its own count; the last rate stays visible
		// until the next measurement replaces it.
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		expect(store.getState().rateSample).toMatchObject({ tokens: 0 });
		expect(store.getState().liveRate).toBe(50);

		spy.mockRestore();
	});

	it("reports no rate until output has run for a full second", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(350) },
		} as never);

		now = 1_600;
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "b".repeat(350) },
		} as never);
		// 600 ms of output is a chunking artefact, not generation speed, so nothing is shown.
		expect(store.getState().liveRate).toBeUndefined();

		now = 2_000;
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "c".repeat(700) },
		} as never);
		// 300 tokens over the full second since the first sample.
		expect(store.getState().liveRate).toBe(300);

		spy.mockRestore();
	});

	it("replaces the estimate with the provider's own output count when the message ends", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		now = 3_000;
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(700) },
		} as never);
		now = 5_000;
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "b".repeat(700) },
		} as never);
		store.getState().handleEvent({
			type: "message_end",
			message: { role: "assistant", content: [], usage: { output: 200 }, timestamp: 1 },
		} as never);
		// 200 tokens over the 2s between the first token at t=3000 and the last at t=5000,
		// not over the 4s since the message began: the wait is reported separately.
		expect(store.getState().liveRate).toBe(100);
		expect(store.getState().ttft).toBe(2_000);

		spy.mockRestore();
	});

	it("counts streamed tool-call arguments as generated tokens", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, id: "t1", toolName: "write" },
		} as never);

		now = 3_000;
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: "x".repeat(350) },
		} as never);
		// "write" + 350 argument characters is 355 chars -> 102 tokens over 2s. The name
		// and JSON body are billed as output, so a call-only message still has a rate.
		expect(store.getState().liveRate).toBe(50);

		spy.mockRestore();
	});

	it("learns the ratio from a settled message that arrived without deltas", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		now = 5_000;
		store.getState().handleEvent({
			type: "message_end",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "a".repeat(300) },
					{ type: "toolCall", id: "t1", name: "write", arguments: { path: "a.txt" } },
				],
				usage: { output: 100 },
				timestamp: 1,
			},
		} as never);

		// The settled count has to include the call's JSON, like the streaming estimate.
		const chars = 300 + "write".length + JSON.stringify({ path: "a.txt" }).length;
		expect(store.getState().charsPerToken).toBeCloseTo(0.4 * 3.5 + 0.6 * (chars / 100), 5);
		// Without a single delta there is no window to measure a rate over, so the
		// status bar keeps showing nothing rather than a number for the whole request.
		expect(store.getState().liveRate).toBeUndefined();

		spy.mockRestore();
	});

	it("keeps TTFT out of the generation rate and visible until the next message", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		// Ten seconds pass before the first token; that wait is reported as TTFT.
		now = 11_000;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(350) },
		} as never);
		expect(store.getState().ttft).toBe(10_000);

		now = 13_000;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "b".repeat(350) },
		} as never);
		// 100 more tokens over the 2s since the first sample.
		expect(store.getState().liveRate).toBe(50);

		now = 14_000;
		store.getState().handleEvent({
			type: "message_end",
			message: { role: "assistant", content: [], usage: { output: 200 }, timestamp: 1 },
		} as never);
		// 200 tokens over the 2s the first and last token span, rather than the 10s the
		// message spent waiting for its first one.
		expect(store.getState().liveRate).toBe(100);
		// The settled value stays on screen until the next message starts waiting.
		expect(store.getState().ttft).toBe(10_000);

		now = 15_000;
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		expect(store.getState().ttft).toBeUndefined();
		now = 16_000;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "c" },
		} as never);
		expect(store.getState().ttft).toBe(1_000);

		spy.mockRestore();
	});

	it("times the wait from `turn_start`, since pi reports `message_start` only after the provider answered", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		// The order pi actually emits (measured against a live rpc process): the run
		// starts, the request goes out on `turn_start`, and the assistant
		// `message_start` follows the provider's first bytes two seconds later. There
		// is no delta in between, so timing from `message_start` reported 0.0s for
		// every response however long the model took to answer.
		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "turn_start" } as never);
		now = 3_000;
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		expect(store.getState().ttft).toBeUndefined();
		now = 3_001;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a" },
		} as never);
		// The two seconds the request was in flight, not the millisecond between the
		// response's start and its first token.
		expect(store.getState().ttft).toBe(2_001);

		// Every turn of a run restarts the wait: a run walks through tool calls, and
		// each model call has its own time to first token.
		now = 9_000;
		store.getState().handleEvent({ type: "message_end", message: { role: "assistant", content: [] } } as never);
		store.getState().handleEvent({ type: "turn_end" } as never);
		// A settled turn keeps its reading on screen until the next one starts waiting.
		expect(store.getState().ttft).toBe(2_001);
		now = 12_000;
		store.getState().handleEvent({ type: "turn_start" } as never);
		expect(store.getState().ttft).toBeUndefined();
		now = 15_000;
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		now = 15_500;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "b" },
		} as never);
		expect(store.getState().ttft).toBe(3_500);

		spy.mockRestore();
	});

	it("stops a wait that never produced a token once the run settles", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "turn_start" } as never);
		// A request that fails before its first token settles the run. Leaving the
		// baseline behind made the status bar count a wait for a response that would
		// never arrive.
		now = 4_000;
		store.getState().handleEvent({ type: "agent_settled" } as never);
		expect(store.getState().rateStartedAt).toBeUndefined();
		expect(store.getState().ttft).toBeUndefined();

		spy.mockRestore();
	});

	it("keeps the last measured rate when a buffered stream makes the window meaningless", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		// A gateway that buffers the stream: the wait is real, then the whole message
		// lands at once and the provider reports its count 30 ms later. That used to be
		// 1240 tokens / 0.03 s = 41 333 tok/s in the status bar.
		now = 3_000;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(1240 * 3.5) },
		} as never);
		now = 3_030;
		store.getState().handleEvent({
			type: "message_end",
			message: { role: "assistant", content: [], usage: { output: 1240 }, timestamp: 1 },
		} as never);

		expect(store.getState().ttft).toBe(2_000);
		expect(store.getState().liveRate).toBeUndefined();

		spy.mockRestore();
	});

	it("calibrates the character heuristic from the settled output count", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		now = 3_000;
		// 700 characters for 200 reported tokens -> 3.5 chars/token... use 700/350.
		store.getState().handleEvent({
			type: "message_update",
			usage: { output: 0 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(700) },
		} as never);
		now = 5_000;
		store.getState().handleEvent({
			type: "message_end",
			message: { role: "assistant", content: [], usage: { output: 350 }, timestamp: 1 },
		} as never);
		// 700 chars / 350 tokens = 2 chars per token, folded in from the 3.5 default.
		expect(store.getState().charsPerToken).toBeCloseTo(0.4 * 3.5 + 0.6 * 2, 5);

		spy.mockRestore();
	});

	it("settles a non-streaming tool call at message_end so bash execution is never counted as TTFT", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "turn_start" } as never);
		now = 2_500;
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		// A non-streaming gateway delivers the bash tool call only in `message_end`.
		now = 2_600;
		store.getState().handleEvent({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "sleep 20" } }],
				stopReason: "toolUse",
				usage: { output: 20 },
				timestamp: now,
			},
		} as never);
		expect(store.getState().ttft).toBe(1_600);

		// Bash runs for 20 s: the settled TTFT stays frozen instead of ticking up.
		store.getState().handleEvent({
			type: "tool_execution_start",
			toolCallId: "call-1",
			toolName: "bash",
			args: { command: "sleep 20" },
		} as never);
		now = 22_600;
		store.getState().handleEvent({
			type: "tool_execution_end",
			toolCallId: "call-1",
			toolName: "bash",
			result: { content: [{ type: "text", text: "done" }] },
			durationMs: 20_000,
		} as never);
		store.getState().handleEvent({ type: "turn_end" } as never);
		expect(store.getState().ttft).toBe(1_600);

		// The next turn times only its own wait, not the bash execution ahead of it.
		store.getState().handleEvent({ type: "turn_start" } as never);
		expect(store.getState().ttft).toBeUndefined();
		now = 24_000;
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		now = 24_100;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "ok" },
		} as never);
		expect(store.getState().ttft).toBe(1_500);

		spy.mockRestore();
	});

	it("clears an unfinished TTFT wait on tool execution, turn end, failed messages and retry backoff", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		// Case 1: tool_execution_start arrives while still waiting (no deltas / no message_end).
		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "turn_start" } as never);
		now = 2_000;
		store.getState().handleEvent({
			type: "tool_execution_start",
			toolCallId: "call-2",
			toolName: "bash",
			args: { command: "make" },
		} as never);
		expect(store.getState().rateStartedAt).toBeUndefined();
		expect(store.getState().ttft).toBeUndefined();

		// Even if a later assistant message arrives without a fresh `turn_start`,
		// bash execution time is not inherited as its TTFT baseline.
		now = 32_000;
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		now = 32_500;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "done" },
		} as never);
		expect(store.getState().ttft).toBe(500);

		// Case 2: failed message followed by auto-retry backoff does not stay waiting.
		now = 40_000;
		store.getState().handleEvent({ type: "turn_start" } as never);
		now = 41_000;
		store.getState().handleEvent({
			type: "message_end",
			message: { role: "assistant", content: [], stopReason: "error", timestamp: now },
		} as never);
		expect(store.getState().rateStartedAt).toBeUndefined();
		expect(store.getState().ttft).toBeUndefined();

		// Case 3: direct auto_retry_start or turn_end also clears an unfinished wait.
		now = 50_000;
		store.getState().handleEvent({ type: "turn_start" } as never);
		store.getState().handleEvent({
			type: "auto_retry_start",
			attempt: 1,
			maxAttempts: 3,
			delayMs: 5_000,
			errorMessage: "429",
		} as never);
		expect(store.getState().rateStartedAt).toBeUndefined();

		now = 60_000;
		store.getState().handleEvent({ type: "turn_start" } as never);
		store.getState().handleEvent({ type: "turn_end" } as never);
		expect(store.getState().rateStartedAt).toBeUndefined();

		spy.mockRestore();
	});

	it("excludes post-turn_start threshold compaction from TTFT", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start" } as never);
		store.getState().handleEvent({ type: "turn_start" } as never);
		now = 1_100;
		store.getState().handleEvent({ type: "compaction_start", reason: "threshold" } as never);
		// Paused during compaction so the status bar does not tick as waiting for a token.
		expect(store.getState().rateStartedAt).toBeUndefined();
		expect(store.getState().ttft).toBeUndefined();

		// 10 s of compaction finishes; the model request begins right after.
		now = 11_100;
		store.getState().handleEvent({ type: "compaction_end", reason: "threshold", aborted: false } as never);
		expect(store.getState().rateStartedAt).toBe(11_100);

		now = 13_100;
		store.getState().handleEvent({ type: "message_start", message: { role: "assistant" } } as never);
		now = 13_200;
		store.getState().handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi" },
		} as never);
		// 2.1 s on the model call, not 12.2 s including compaction.
		expect(store.getState().ttft).toBe(2_100);

		// A manual or aborted compaction while idle never starts a TTFT wait.
		store.getState().handleEvent({ type: "agent_settled" } as never);
		now = 20_000;
		store.getState().handleEvent({ type: "compaction_start", reason: "manual" } as never);
		now = 25_000;
		store.getState().handleEvent({ type: "compaction_end", reason: "manual", aborted: false } as never);
		expect(store.getState().ttft).toBe(2_100);

		spy.mockRestore();
	});
});

describe("live session in the sidebar", () => {
	const pi = () =>
		(
			window as unknown as {
				pi: {
					getLiveSession: () => Promise<unknown>;
					newSession: { mockResolvedValueOnce: (value: unknown) => void };
				};
			}
		).pi;

	it("prepends a session the listing has not caught up with", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		pi().getLiveSession = async () => ({ sessionFile: "/s/live.jsonl", sessionId: "live", cwd: "/w", messageCount: 2 });

		await store.getState().refreshSessions();

		const listed = store.getState().sessions;
		// The count comes from pi, not a placeholder: the row is on screen until the
		// next listing re-reads the file, and "new session, 0 messages" is what made
		// an empty reservation look like a conversation.
		expect(listed[0]).toMatchObject({ path: "/s/live.jsonl", id: "live", messageCount: 2 });
		expect(listed).toHaveLength(sessions.length + 1);
	});

	it("leaves an untouched new session off the rail", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		// pi reserves the path but writes no file until the first message; a row now
		// could never be deleted, because deleting it only opens another blank.
		pi().getLiveSession = async () => ({ sessionFile: "/s/new.jsonl", sessionId: "new", cwd: "/w", messageCount: 0 });

		await store.getState().refreshSessions();

		expect(store.getState().sessions.map((entry) => entry.path)).toEqual(sessions.map((entry) => entry.path));
	});

	it("does not put the replacement blank back after deleting the new session", async () => {
		const store = await freshStore();
		const blank = {
			path: "/s/new.jsonl",
			id: "new",
			cwd: "/w",
			created: "",
			modified: "2024-01-05T00:00:00Z",
			messageCount: 0,
			firstMessage: "",
		};
		store.setState({ cwd: "/w", sessions: [blank], activePath: blank.path, blankSessionPath: blank.path });
		pi().newSession.mockResolvedValueOnce({
			status: "ready",
			sessionKey: "k-replacement",
			sessionPath: "/s/replacement.jsonl",
			cwd: "/w",
			state: {
				sessionId: "replacement",
				sessionFile: "/s/replacement.jsonl",
				thinkingLevel: "off",
				isStreaming: false,
				isCompacting: false,
				autoCompactionEnabled: true,
				messageCount: 0,
				pendingMessageCount: 0,
			},
		});
		// The fresh process the delete opens is untouched too, so it has no row.
		pi().getLiveSession = async () => ({
			sessionFile: "/s/replacement.jsonl",
			sessionId: "replacement",
			cwd: "/w",
			messageCount: 0,
		});

		await store.getState().deleteOne(blank.path);

		expect(store.getState().sessions.map((entry) => entry.path)).toEqual(sessions.map((entry) => entry.path));
		// The open view moved onto the replacement, not back onto the deleted path.
		expect(store.getState().blankSessionPath).toBe("/s/replacement.jsonl");
	});

	it("does not duplicate a session that is already on disk", async () => {
		const store = await freshStore();
		store.setState({ cwd: "/w" });
		pi().getLiveSession = async () => ({
			sessionFile: "/s/b.jsonl",
			sessionId: "b",
			cwd: "/w",
			messageCount: 0,
		});

		await store.getState().refreshSessions();
		expect(store.getState().sessions.filter((entry) => entry.path === "/s/b.jsonl")).toHaveLength(1);
	});
});
