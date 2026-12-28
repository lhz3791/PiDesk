import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePiStore as store } from "../src/renderer/src/app/store";
import { forgetAllSessions } from "../src/renderer/src/features/chat/buffers";
import { sessionState } from "./helpers/session";
import type { SessionStats, TranscriptPage } from "../src/shared/protocol/types";

function pendingPage() {
	let resolve!: (page: TranscriptPage) => void;
	const promise = new Promise<TranscriptPage>((complete) => {
		resolve = complete;
	});
	return { promise, resolve };
}
const main = "/w/main.jsonl";
const oc = "acp://opencode/ses_long";
const key = "long";
const paths = ["/w/saved.jsonl", oc, "acp://codex/thread", "acp://claude/id", "acp://gemini/id"];
const rows = (start: number, count: number) =>
	Array.from({ length: count }, (_, i) => ({
		role: "user" as const,
		content: String(start + i),
		timestamp: start + i,
	}));
const stats = (sessionFile: string, tokens: number): SessionStats => ({
	sessionFile,
	sessionId: sessionFile,
	userMessages: 200,
	assistantMessages: 0,
	toolCalls: 0,
	totalMessages: 200,
	cost: 0,
	tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	contextUsage: { tokens, contextWindow: 1000, percent: tokens / 10 },
});
const ready = (path: string, sessionKey = key) => ({
	status: "ready" as const,
	sessionPath: path,
	sessionKey,
	state: sessionState(path, { messageCount: 200 }),
});
const tail = (path: string) => ({
	...ready(path),
	transcript: rows(120, 80),
	transcriptOffset: 120,
	transcriptTotal: 200,
});
const bridge = {
	switchSession: vi.fn(),
	openBackground: vi.fn(),
	newSession: vi.fn(),
	retainSessions: vi.fn(),
	getMessagesPage: vi.fn(),
	getSessionStats: vi.fn(),
	readSessionMessages: vi.fn(),
};
const pane = () => store.getState().extraPanes[0]!.view;
beforeEach(() => {
	for (const mock of Object.values(bridge)) mock.mockReset();
	forgetAllSessions();
	bridge.retainSessions.mockResolvedValue(undefined);
	bridge.getSessionStats.mockResolvedValue(undefined);
	bridge.openBackground.mockImplementation(async (path: string) => tail(path));
	bridge.switchSession.mockImplementation(async (path: string) => ready(path, path === main ? "main" : key));
	bridge.getMessagesPage.mockImplementation(async (_key: string, before: number, limit = 80) => {
		const end = Math.min(before, 200);
		const offset = Math.max(0, end - limit);
		return { offset, total: 200, messages: rows(offset, end - offset), hasMore: offset > 0 };
	});
	vi.stubGlobal("window", { pi: bridge });
	store.setState({
		...store.getInitialState(),
		cwd: "/w",
		activePath: main,
		activeSessionKey: "main",
		session: sessionState(main),
		status: "ready",
		stats: stats(main, 10),
		refreshDetails: vi.fn(),
		refreshSessions: vi.fn(),
		refreshState: vi.fn(),
	});
});
afterEach(() => vi.unstubAllGlobals());

describe("split history", () => {
	it.each(["pi", "opencode", "codex"] as const)(
		"retains the mobile %s composer with and without split panes",
		async (harnessId) => {
			vi.stubGlobal("window", { pi: bridge, __PIDESK_MOBILE__: {} });
			const path = harnessId === "pi" ? "/w/saved.jsonl" : `acp://${harnessId}/saved`;
			bridge.newSession.mockResolvedValue({
				status: "ready",
				harnessId,
				sessionKey: "fresh",
				state: sessionState(path, { messageCount: 0 }),
			});
			await store.getState().newSession({ harnessId });
			expect(bridge.retainSessions).toHaveBeenLastCalledWith(["fresh"]);
			await store.getState().switchSession(path);
			expect(bridge.retainSessions).toHaveBeenLastCalledWith([key]);
			bridge.openBackground.mockResolvedValue(ready(main, "main"));
			await store.getState().addSplitPane(main);
			expect(bridge.retainSessions).toHaveBeenLastCalledWith([key, "main"]);
			store.getState().closeSplitPane(main);
			expect(bridge.retainSessions).toHaveBeenLastCalledWith([key]);
		},
	);

	it.each(paths)("keeps every page across focus changes for %s", async (path) => {
		const { addSplitPane, loadEarlierMessages, focusSplitPane } = store.getState();
		bridge.getSessionStats.mockResolvedValue(stats(path, 800));
		await addSplitPane(path);
		expect(bridge.readSessionMessages).not.toHaveBeenCalled();
		expect(bridge.getSessionStats).toHaveBeenCalledWith(key);
		expect(pane().stats?.contextUsage?.tokens).toBe(800);
		expect(pane().transcriptOffset).toBe(120);
		expect(await loadEarlierMessages(80, path)).toBe(true);
		expect(bridge.getMessagesPage).toHaveBeenCalledWith(key, 120, 80);
		expect(pane().items[0]?.text).toBe("40");
		expect(store.getState().items).toEqual([]);
		await focusSplitPane(path);
		expect(store.getState().transcriptOffset).toBe(40);
		expect(store.getState().stats?.contextUsage?.tokens).toBe(800);
		expect(pane().stats?.contextUsage?.tokens).toBe(10);
		await loadEarlierMessages();
		await focusSplitPane(main);
		expect(pane().transcriptOffset).toBe(0);
		expect(pane().transcriptTotal).toBe(200);
		expect(pane().items.map((i) => i.text)).toEqual(rows(0, 200).map((m) => m.content));
	});

	it("fetches a warm pane by key even if a live delta arrives first", async () => {
		const page = pendingPage();
		bridge.openBackground.mockResolvedValue(ready(oc));
		bridge.getMessagesPage.mockReturnValueOnce(page.promise);
		const opening = store.getState().addSplitPane(oc);
		await vi.waitFor(() => expect(bridge.getMessagesPage).toHaveBeenCalledWith(key, Number.MAX_SAFE_INTEGER));
		store.getState().handleEvent({
			type: "message_update",
			sessionKey: key,
			sessionPath: oc,
			assistantMessageEvent: { type: "text_delta", delta: "live", contentIndex: 0 },
		});
		page.resolve({ offset: 120, total: 200, hasMore: true, messages: rows(120, 80) });
		await opening;
		expect(pane().streaming?.text).toBe("live");
		expect(pane().items).toHaveLength(80);
		await store.getState().focusSplitPane(oc);
		expect(store.getState().streaming?.text).toBe("live");
		expect(store.getState().transcriptOffset).toBe(120);
	});

	it("isolates retired keys and ignores a late page after closing and reopening", async () => {
		await store.getState().addSplitPane(oc);
		const page = pendingPage();
		bridge.getMessagesPage.mockReturnValueOnce(page.promise);
		const loading = store.getState().loadEarlierMessages(80, oc);
		store.getState().closeSplitPane(oc);
		await store.getState().addSplitPane(oc);
		store.getState().handleEvent({ type: "session_stats", sessionPath: oc, sessionKey: key, stats: stats(oc, 765) });
		store
			.getState()
			.handleEvent({ type: "session_stats", sessionPath: oc, sessionKey: "retired", stats: stats(oc, 100) });
		store.getState().handleSplitStatus({ ...ready(oc, "retired"), status: "stopped" });
		page.resolve({ offset: 40, total: 200, hasMore: true, messages: rows(40, 80) });
		expect(await loading).toBe(false);
		expect(pane().transcriptOffset).toBe(120);
		expect(pane().stats?.contextUsage?.tokens).toBe(765);
		expect(store.getState().extraPanes[0]?.status).toBe("ready");
	});

	it("pins the original conversation before a new split can reuse it", async () => {
		store.setState({
			activeSessionKey: key,
			activePath: oc,
			session: sessionState(oc),
			stats: stats(oc, 800),
			items: [{ id: "first", kind: "user", text: "keep", timestamp: 1 }],
			transcriptOffset: 120,
			transcriptTotal: 200,
		});
		bridge.newSession.mockImplementation(async () => {
			expect(bridge.retainSessions).toHaveBeenCalledWith([key]);
			return ready(main, "main");
		});
		await store.getState().newSplitSession();
		expect(bridge.openBackground).not.toHaveBeenCalled();
		expect(pane().stats?.contextUsage?.tokens).toBe(800);
		expect(pane().items[0]?.text).toBe("keep");
		await store.getState().closeActivePane();
		expect(store.getState().transcriptOffset).toBe(120);
		expect(store.getState().items[0]?.text).toBe("keep");
	});

	it("keeps pane updates after closing it and returning through the sidebar", async () => {
		await store.getState().addSplitPane(oc);
		await store.getState().focusSplitPane(oc);
		await store.getState().focusSplitPane(main);
		store.getState().handleEvent({ type: "message_end", sessionKey: key, sessionPath: oc, message: rows(200, 1)[0]! });
		store.getState().closeSplitPane(oc);
		await store.getState().switchSession(oc);
		expect(store.getState().items.at(-1)?.text).toBe("200");
		expect(store.getState().transcriptOffset).toBe(120);
	});

	it("waits for the same initial page when a pane is focused during an open", async () => {
		const page = pendingPage();
		bridge.openBackground.mockResolvedValue(ready(oc));
		bridge.getMessagesPage.mockReturnValueOnce(page.promise);
		const opening = store.getState().addSplitPane(oc);
		const focusing = store.getState().focusSplitPane(oc);
		await vi.waitFor(() => expect(bridge.getMessagesPage).toHaveBeenCalledTimes(1));
		expect(bridge.switchSession).not.toHaveBeenCalled();
		store.getState().handleEvent({ type: "message_end", sessionKey: key, sessionPath: oc, message: rows(199, 1)[0]! });
		page.resolve({ offset: 120, total: 200, hasMore: true, messages: rows(120, 80) });
		await Promise.all([opening, focusing]);
		expect(store.getState().activeSessionKey).toBe(key);
		expect(store.getState().items.map((i) => i.text)).toEqual(rows(120, 80).map((m) => m.content));
		expect(store.getState().transcriptOffset).toBe(120);
	});

	it("keeps the same first-token wait, run clock and rate through compaction and promotion", async () => {
		await store.getState().addSplitPane(oc);
		const { handleEvent, focusSplitPane } = store.getState();
		const target = { sessionKey: key, sessionPath: oc };
		handleEvent({ ...target, type: "agent_start" }, 100);
		handleEvent({ ...target, type: "turn_start" }, 150);
		handleEvent({ ...target, type: "compaction_start", reason: "threshold" }, 200);
		handleEvent({ ...target, type: "compaction_end", reason: "threshold" }, 5000);
		for (const now of [5200, 6200])
			handleEvent(
				{
					...target,
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "x".repeat(175) },
				},
				now,
			);
		expect(store.getState().sessionRates[oc]).toBe(50);
		expect(pane().rate).toBe(50);
		await focusSplitPane(oc);
		expect(store.getState()).toMatchObject({ ttft: 200, liveRate: 50, runStartedAt: 100 });
	});

	it("restores partial output from before and after opening a warm pane", async () => {
		store.setState({
			activeSessionKey: key,
			activePath: oc,
			session: sessionState(oc, { isStreaming: true }),
			transcriptOffset: 120,
			transcriptTotal: 200,
		});
		const { handleEvent, switchSession, addSplitPane, focusSplitPane } = store.getState();
		const delta = (text: string) =>
			handleEvent({
				sessionKey: key,
				sessionPath: oc,
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
			});
		delta("before ");
		await switchSession(main);
		delta("background ");
		bridge.openBackground.mockResolvedValue(ready(oc));
		await addSplitPane(oc);
		delta("pane");
		await focusSplitPane(oc);
		expect(store.getState().streaming?.text).toBe("before background pane");
		expect(store.getState().transcriptOffset).toBe(120);
	});
});
