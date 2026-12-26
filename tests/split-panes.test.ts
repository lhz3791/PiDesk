/**
 * Split view: several sessions beside the active column.
 *
 * The store keeps one live transcript per extra pane while the main column keeps
 * the session the user types into. These tests pin the parts that make that safe:
 * adding a pane boots a background process without moving the active one, pane
 * events fold into their own view, focusing a pane swaps it with the main column,
 * and the four-pane cap holds.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent, PiStatusPayload } from "../src/shared/protocol/types";
import { sessionState } from "./helpers/session";

import { usePiStore } from "../src/renderer/src/app/store";
import {
	foldPaneEvent,
	emptyPaneView,
	hasSessionDrag,
	MAX_SPLIT_EXTRAS,
	moveSplitOrder,
	paneStatusLabel,
	readSessionDrag,
	SESSION_DRAG_TYPE,
	sessionDragData,
	splitOrderAfterOpen,
	splitPaths,
} from "../src/renderer/src/features/split/model";

const bridge = {
	newSession: vi.fn(),
	readSessionMessages: vi.fn(),
	openBackground: vi.fn(),
	retainSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	listSessions: vi.fn(),
	listArchivedSessions: vi.fn(),
	switchSession: vi.fn(),
	notify: vi.fn(),
};

const userMessage = (text: string, timestamp = 1) => ({ role: "user" as const, content: text, timestamp });

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.readSessionMessages.mockResolvedValue([]);
	bridge.retainSessions.mockResolvedValue(undefined);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getMessages.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.listSessions.mockResolvedValue([]);
	bridge.listArchivedSessions.mockResolvedValue([]);
	bridge.notify.mockResolvedValue(undefined);
	bridge.newSession.mockResolvedValue({
		status: "ready",
		sessionKey: "k-new",
		sessionPath: "/w/new.jsonl",
		state: sessionState("/w/new.jsonl"),
	});
	bridge.openBackground.mockResolvedValue({
		status: "ready",
		sessionKey: "k-b",
		sessionPath: "/w/b.jsonl",
		state: sessionState("/w/b.jsonl"),
	});
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
	usePiStore.setState({
		cwd: "/w",
		activePath: "/w/a.jsonl",
		activeSessionKey: "k-a",
		status: "ready",
		session: sessionState("/w/a.jsonl"),
		items: [],
		tools: {},
		streaming: null,
		extraPanes: [],
		splitOrder: [],
		notices: [],
		finishedSessions: {},
	});
});

describe("adding a split pane", () => {
	it("boots the session in the background without moving the active one", async () => {
		bridge.readSessionMessages.mockResolvedValue([userMessage("stored question")]);

		await usePiStore.getState().addSplitPane("/w/b.jsonl");

		const state = usePiStore.getState();
		expect(state.activePath).toBe("/w/a.jsonl");
		expect(state.activeSessionKey).toBe("k-a");
		expect(state.extraPanes).toHaveLength(1);
		const pane = state.extraPanes[0]!;
		expect(pane.path).toBe("/w/b.jsonl");
		expect(pane.sessionKey).toBe("k-b");
		expect(pane.status).toBe("ready");
		expect(pane.view.items.map((item) => item.text)).toEqual(["stored question"]);
		expect(bridge.openBackground).toHaveBeenCalledWith("/w/b.jsonl", "/w", true);
		// The process the pane watches is pinned past the background grace.
		expect(bridge.retainSessions).toHaveBeenLastCalledWith(["k-b"]);
	});

	it("keeps the live transcript fallback after a failed disk read", async () => {
		bridge.readSessionMessages.mockRejectedValueOnce(new Error("session not written yet"));
		bridge.openBackground.mockResolvedValueOnce({
			status: "ready",
			sessionKey: "k-b",
			transcript: [userMessage("unsaved")],
		});
		await usePiStore.getState().addSplitPane("/w/b.jsonl");
		expect(bridge.openBackground).toHaveBeenCalledWith("/w/b.jsonl", "/w");
		expect(usePiStore.getState().extraPanes[0]?.view.items[0]?.text).toBe("unsaved");
	});

	it("stops at four panes in total", async () => {
		for (const name of ["b", "c", "d"]) {
			bridge.openBackground.mockResolvedValueOnce({
				status: "ready",
				sessionKey: `k-${name}`,
				sessionPath: `/w/${name}.jsonl`,
				state: sessionState(`/w/${name}.jsonl`),
			});
			await usePiStore.getState().addSplitPane(`/w/${name}.jsonl`);
		}
		expect(usePiStore.getState().extraPanes).toHaveLength(MAX_SPLIT_EXTRAS);

		await usePiStore.getState().addSplitPane("/w/e.jsonl");
		expect(usePiStore.getState().extraPanes).toHaveLength(MAX_SPLIT_EXTRAS);
		expect(usePiStore.getState().notices.at(-1)?.message).toContain("4");
	});

	it("does not let a slow cold answer undo an early ready status", async () => {
		let answer = (_payload: unknown) => {};
		bridge.openBackground.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);

		const opening = usePiStore.getState().addSplitPane("/w/b.jsonl");
		// Let the pane reach the background open, then let pi's boot finish first.
		await new Promise((resolve) => setTimeout(resolve, 0));
		usePiStore.getState().handleSplitStatus({
			status: "ready",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			state: sessionState("/w/b.jsonl"),
		});
		answer({
			status: "starting",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
		});
		await opening;

		const pane = usePiStore.getState().extraPanes[0]!;
		expect(pane.status).toBe("ready");
		expect(pane.view.session?.sessionFile).toBe("/w/b.jsonl");
	});

	it("keeps a failed open as an error pane instead of a blank cell", async () => {
		bridge.openBackground.mockResolvedValueOnce({
			status: "error",
			message: "cannot read session",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
		});

		await usePiStore.getState().addSplitPane("/w/b.jsonl");

		const pane = usePiStore.getState().extraPanes[0]!;
		expect(pane.status).toBe("error");
		expect(pane.message).toBe("cannot read session");
	});
});

describe("pane events", () => {
	beforeEach(async () => {
		await usePiStore.getState().addSplitPane("/w/b.jsonl");
	});

	it("folds a running turn into the pane without touching the active transcript", () => {
		const delta: AgentEvent = {
			type: "message_update",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello" },
		};
		usePiStore.getState().handleEvent(delta);

		expect(usePiStore.getState().extraPanes[0]!.view.streaming?.text).toBe("hello");
		expect(usePiStore.getState().streaming).toBeNull();
		expect(usePiStore.getState().items).toEqual([]);

		usePiStore.getState().handleEvent({ type: "agent_settled", sessionKey: "k-b", sessionPath: "/w/b.jsonl" });
		const pane = usePiStore.getState().extraPanes[0]!;
		expect(pane.view.streaming).toBeNull();
		expect(pane.view.items.map((item) => item.text)).toEqual(["hello"]);
		// A visible pane is not "finished in the background": the user watched it.
		expect(usePiStore.getState().finishedSessions["/w/b.jsonl"]).toBeUndefined();
	});

	it("applies a background process status to its pane", () => {
		usePiStore.getState().handleSplitStatus({
			status: "ready",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			state: { ...sessionState("/w/b.jsonl"), isStreaming: true },
		});
		const pane = usePiStore.getState().extraPanes[0]!;
		expect(pane.status).toBe("ready");
		expect(pane.view.session?.isStreaming).toBe(true);
	});

	it("measures the pane's own output rate instead of borrowing the active one", () => {
		// The pane has no status bar under it, so its badge reads a number measured
		// here. One second of its own deltas gives a reading; the active session's
		// rate must not move (the sample is per pane, per message).
		usePiStore.setState({ liveRate: 42 });
		usePiStore.getState().handleEvent(
			{
				type: "message_start",
				sessionKey: "k-b",
				sessionPath: "/w/b.jsonl",
				message: { role: "assistant" },
			} as unknown as AgentEvent,
			1_000,
		);
		const delta = (text: string): AgentEvent => ({
			type: "message_update",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
		});
		usePiStore.getState().handleEvent(delta("a".repeat(70)), 1_000);
		// A second of the pane's own arrivals: 70 chars ≈ 20 tokens over one second.
		usePiStore.getState().handleEvent(delta("a".repeat(70)), 2_000);

		const pane = usePiStore.getState().extraPanes[0]!;
		expect(pane.view.rate).toBeGreaterThan(0);
		expect(pane.view.rate).toBeLessThan(30);
		expect(usePiStore.getState().liveRate).toBe(42);

		// A new run starts a new measurement rather than continuing the old one.
		usePiStore.getState().handleEvent({ type: "agent_start", sessionKey: "k-b", sessionPath: "/w/b.jsonl" }, 3_000);
		expect(usePiStore.getState().extraPanes[0]!.view.rate).toBeUndefined();
	});
});

describe("pane status", () => {
	it("words every cell the same way, the selected one included", () => {
		// The active pane used to show no state at all while a turn streamed in it,
		// because only the background panes asked for a label.
		expect(paneStatusLabel("ready", { isStreaming: true, isCompacting: true })).toBe("status.compacting");
		expect(paneStatusLabel("ready", { isStreaming: false, isCompacting: true })).toBe("status.compacting");
		expect(paneStatusLabel("ready", { isStreaming: true })).toBe("status.working");
		expect(paneStatusLabel("ready", { isStreaming: false })).toBe("status.idle");
		expect(paneStatusLabel("ready", null)).toBe("status.idle");
		expect(paneStatusLabel("starting", null)).toBe("status.starting");
		expect(paneStatusLabel("error", null)).toBe("status.error");
	});
});

describe("focusing a pane", () => {
	it("swaps the pane with the main column so the old active session stays visible", async () => {
		await usePiStore.getState().addSplitPane("/w/b.jsonl");
		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			state: sessionState("/w/b.jsonl"),
		} satisfies PiStatusPayload);
		bridge.getState.mockResolvedValue(sessionState("/w/b.jsonl"));

		await usePiStore.getState().focusSplitPane("/w/b.jsonl");

		const state = usePiStore.getState();
		expect(state.activePath).toBe("/w/b.jsonl");
		expect(state.extraPanes.map((pane) => pane.path)).toEqual(["/w/a.jsonl"]);
		// The outgoing column keeps its view and its cell; only the active flag moved.
		expect(state.extraPanes[0]!.sessionKey).toBe("k-a");
		expect(state.splitOrder).toEqual(["/w/a.jsonl", "/w/b.jsonl"]);
	});

	it("activates a later pane without moving it in the grid", async () => {
		bridge.openBackground.mockResolvedValueOnce({
			status: "ready",
			sessionKey: "k-c",
			sessionPath: "/w/c.jsonl",
			state: sessionState("/w/c.jsonl"),
		});
		await usePiStore.getState().addSplitPane("/w/b.jsonl");
		await usePiStore.getState().addSplitPane("/w/c.jsonl");
		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-c",
			sessionPath: "/w/c.jsonl",
			state: sessionState("/w/c.jsonl"),
		} satisfies PiStatusPayload);
		bridge.getState.mockResolvedValue(sessionState("/w/c.jsonl"));

		await usePiStore.getState().focusSplitPane("/w/c.jsonl");

		const state = usePiStore.getState();
		expect(state.activePath).toBe("/w/c.jsonl");
		// C stays in the third cell; the other two keep their slots.
		expect(state.splitOrder).toEqual(["/w/a.jsonl", "/w/b.jsonl", "/w/c.jsonl"]);
		expect(state.extraPanes.map((pane) => pane.path).sort()).toEqual(["/w/a.jsonl", "/w/b.jsonl"]);
	});

	it("shows a pane's own settled view after focusing it", async () => {
		await usePiStore.getState().addSplitPane("/w/b.jsonl");
		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			state: sessionState("/w/b.jsonl"),
		} satisfies PiStatusPayload);
		bridge.getState.mockResolvedValue(sessionState("/w/b.jsonl"));
		await usePiStore.getState().focusSplitPane("/w/b.jsonl");

		// The run starts while B is on screen, and continues while it is a pane:
		// only the pane sees the settle, the snapshot taken on the way out does not.
		usePiStore.getState().handleEvent({
			type: "agent_start",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
		});
		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-a",
			sessionPath: "/w/a.jsonl",
			state: sessionState("/w/a.jsonl"),
		} satisfies PiStatusPayload);
		bridge.getState.mockResolvedValue(sessionState("/w/a.jsonl"));
		await usePiStore.getState().focusSplitPane("/w/a.jsonl");
		usePiStore.getState().handleEvent({
			type: "message_update",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "answered in a pane" },
		});
		usePiStore.getState().handleEvent({
			type: "agent_settled",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
		});

		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			state: sessionState("/w/b.jsonl"),
		} satisfies PiStatusPayload);
		bridge.getState.mockResolvedValue(sessionState("/w/b.jsonl"));
		await usePiStore.getState().focusSplitPane("/w/b.jsonl");

		// The run is over: promoting the pane must not resurrect the snapshot's
		// streaming flag and its truncated transcript.
		expect(usePiStore.getState().session?.isStreaming).toBe(false);
		expect(usePiStore.getState().items.map((item) => item.text)).toEqual(["answered in a pane"]);
	});

	it("keeps the pane's order when it had buffered background events", async () => {
		// A session that streamed before its pane opened left events buffered for a
		// replay. The pane then watched the session live and finished. Promoting it
		// used to restore the pre-pane snapshot, start replaying that buffer, and
		// let a later slice fold its older turns in after the view on screen — the
		// transcript read backwards after the click.
		const path = "/w/replay.jsonl";
		const key = "k-replay";
		usePiStore.setState({
			activePath: path,
			activeSessionKey: key,
			session: sessionState(path),
			items: [{ id: "snap", kind: "user", text: "old snapshot question", timestamp: 1 }],
		});
		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-a",
			sessionPath: "/w/a.jsonl",
			state: sessionState("/w/a.jsonl"),
		} satisfies PiStatusPayload);
		await usePiStore.getState().switchSession("/w/a.jsonl");

		// The run continues in the background, so its events are buffered; more than
		// one replay slice leaves a tail that lands after the promotion.
		usePiStore.getState().handleEvent({ type: "agent_start", sessionKey: key, sessionPath: path });
		for (let index = 0; index < 600; index += 1) {
			usePiStore.getState().handleEvent({
				type: "message_update",
				sessionKey: key,
				sessionPath: path,
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: `delta ${index} ` },
			});
		}
		usePiStore.getState().handleEvent({
			type: "message_end",
			sessionKey: key,
			sessionPath: path,
			message: { role: "assistant", content: [{ type: "text", text: "old streamed answer" }], timestamp: 2 },
		} as AgentEvent);
		usePiStore.getState().handleEvent({ type: "agent_settled", sessionKey: key, sessionPath: path });

		// The pane opens afterwards: its view is the stored transcript.
		bridge.readSessionMessages.mockResolvedValue([
			{ role: "user", content: "fresh question", timestamp: 10 },
			{ role: "assistant", content: [{ type: "text", text: "fresh answer" }], timestamp: 20 },
		]);
		bridge.openBackground.mockResolvedValue({
			status: "ready",
			sessionKey: key,
			sessionPath: path,
			state: sessionState(path),
		} satisfies PiStatusPayload);
		await usePiStore.getState().addSplitPane(path);

		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: key,
			sessionPath: path,
			state: sessionState(path),
		} satisfies PiStatusPayload);
		bridge.getState.mockResolvedValue(sessionState(path));
		await usePiStore.getState().focusSplitPane(path);

		// Give a leftover replay slice its chance to run before asserting.
		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(usePiStore.getState().items.map((item) => item.text)).toEqual(["fresh question", "fresh answer"]);
	});
});

describe("closing the main column", () => {
	it("promotes the first extra pane and leaves the rest in place", async () => {
		bridge.openBackground.mockResolvedValueOnce({
			status: "ready",
			sessionKey: "k-c",
			sessionPath: "/w/c.jsonl",
			state: sessionState("/w/c.jsonl"),
		});
		await usePiStore.getState().addSplitPane("/w/b.jsonl");
		await usePiStore.getState().addSplitPane("/w/c.jsonl");
		bridge.switchSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-b",
			sessionPath: "/w/b.jsonl",
			state: sessionState("/w/b.jsonl"),
		} satisfies PiStatusPayload);
		bridge.getState.mockResolvedValue(sessionState("/w/b.jsonl"));

		await usePiStore.getState().closeActivePane();

		const state = usePiStore.getState();
		expect(state.activePath).toBe("/w/b.jsonl");
		// The closed main column is not kept as a pane, and C keeps its slot.
		expect(state.extraPanes.map((pane) => pane.path)).toEqual(["/w/c.jsonl"]);
		expect(state.splitOrder).toEqual(["/w/b.jsonl", "/w/c.jsonl"]);
	});

	it("has nothing to close without an extra pane", async () => {
		bridge.switchSession.mockClear();
		await usePiStore.getState().closeActivePane();
		expect(bridge.switchSession).not.toHaveBeenCalled();
		expect(usePiStore.getState().activePath).toBe("/w/a.jsonl");
	});
});

describe("split order", () => {
	it("replaces the active cell on a normal open, but never moves a focused pane", () => {
		expect(splitOrderAfterOpen(["/a", "/b", "/c"], "/a", "/d", "replace")).toEqual(["/d", "/b", "/c"]);
		expect(splitOrderAfterOpen(["/a", "/b", "/c"], "/a", "/c", "focus")).toEqual(["/a", "/b", "/c"]);
	});

	it("removes the closed active cell and keeps the next pane in its place", () => {
		expect(splitOrderAfterOpen(["/a", "/b", "/c"], "/a", "/b", "close")).toEqual(["/b", "/c"]);
	});

	it("completes the rendered order with the active column and every live pane", () => {
		// The stored order can lag behind an open the grid already shows; the grid
		// and a drop have to read the same list, or a drag past the active column
		// would compare against a list that does not name it.
		expect(splitPaths("/a", ["/b", "/c"], ["/b"])).toEqual(["/a", "/b", "/c"]);
		expect(splitPaths("/a", ["/b"], ["/b", "/a"])).toEqual(["/b", "/a"]);
	});

	it("moves the dragged cell into the slot the drop hint marked", () => {
		expect(moveSplitOrder(["/a", "/b", "/c"], "/c", "/a")).toEqual(["/c", "/a", "/b"]);
		expect(moveSplitOrder(["/a", "/b", "/c"], "/a", "/b", true)).toEqual(["/b", "/a", "/c"]);
		expect(moveSplitOrder(["/a", "/b"], "/a", "/a")).toEqual(["/a", "/b"]);
	});

	it("reorders the grid from a pane drag", async () => {
		await usePiStore.getState().addSplitPane("/w/b.jsonl");
		bridge.openBackground.mockResolvedValueOnce({
			status: "ready",
			sessionKey: "k-c",
			sessionPath: "/w/c.jsonl",
			state: sessionState("/w/c.jsonl"),
		});
		await usePiStore.getState().addSplitPane("/w/c.jsonl");

		usePiStore.getState().reorderSplitPanes("/w/a.jsonl", "/w/c.jsonl", true);

		expect(usePiStore.getState().splitOrder).toEqual(["/w/b.jsonl", "/w/c.jsonl", "/w/a.jsonl"]);
	});
});

describe("starting a new session in split view", () => {
	it("opens the new session in the main column and moves the old one into a pane", async () => {
		bridge.openBackground.mockResolvedValueOnce({
			status: "ready",
			sessionKey: "k-a",
			sessionPath: "/w/a.jsonl",
			state: sessionState("/w/a.jsonl"),
		});

		await usePiStore.getState().newSplitSession();

		const state = usePiStore.getState();
		expect(state.activePath).toBe("/w/new.jsonl");
		expect(state.extraPanes.map((pane) => pane.path)).toEqual(["/w/a.jsonl"]);
		expect(state.splitOrder).toEqual(["/w/new.jsonl", "/w/a.jsonl"]);
		// The session on screen keeps running in its own pane, in its own folder.
		expect(bridge.openBackground).not.toHaveBeenCalled();
		expect(bridge.retainSessions).toHaveBeenCalledWith(["k-a"]);
	});

	it("leaves the column alone when the open does not move it", async () => {
		// Focusing the untouched blank is the new-session action's answer, and it
		// leaves nothing to put beside the conversation already on screen.
		usePiStore.setState({ blankSessionPath: "/w/a.jsonl" });

		await usePiStore.getState().newSplitSession();

		const state = usePiStore.getState();
		expect(state.activePath).toBe("/w/a.jsonl");
		expect(state.extraPanes).toEqual([]);
	});
});

describe("foldPaneEvent", () => {
	it("flushes a stream that settles without a final message", () => {
		let view = emptyPaneView();
		view = foldPaneEvent(view, {
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial" },
		});
		view = foldPaneEvent(view, { type: "agent_settled" });
		expect(view.streaming).toBeNull();
		expect(view.items.map((item) => item.text)).toEqual(["partial"]);
	});
});

describe("sidebar drag payload", () => {
	it("recognizes the session type and reads the path", () => {
		const transfer = {
			types: [SESSION_DRAG_TYPE, "text/plain"],
			getData: (format: string) => (format === SESSION_DRAG_TYPE ? "/w/b.jsonl" : ""),
		};
		expect(hasSessionDrag(transfer.types)).toBe(true);
		expect(readSessionDrag(transfer)).toEqual({ path: "/w/b.jsonl" });
	});

	it("carries the project so a pane can boot outside the active folder", () => {
		const transfer = {
			types: [SESSION_DRAG_TYPE],
			getData: () => sessionDragData("/w/b.jsonl", "/w"),
		};
		expect(readSessionDrag(transfer)).toEqual({ path: "/w/b.jsonl", cwd: "/w" });
	});

	it("still reads the bare path an older sender put on the type", () => {
		const transfer = { types: [SESSION_DRAG_TYPE], getData: () => "/w/b.jsonl" };
		expect(readSessionDrag(transfer)).toEqual({ path: "/w/b.jsonl" });
	});

	it("leaves a file or plain-text drag to the composer", () => {
		expect(readSessionDrag({ types: ["Files"], getData: () => "file:///tmp/a.png" })).toBeUndefined();
		expect(readSessionDrag({ types: ["text/plain"], getData: () => "/w/b.jsonl" })).toBeUndefined();
	});
});
