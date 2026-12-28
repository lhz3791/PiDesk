import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePiStore } from "../src/renderer/src/app/store";
import { TranscriptView } from "../src/renderer/src/features/chat";
import { t } from "../src/renderer/src/i18n";
import { Titlebar } from "../src/renderer/src/app/Titlebar";
import { StatusMetrics, StatusPill } from "../src/renderer/src/features/status";
import { UsagePanel } from "../src/renderer/src/features/usage";
import { SessionHeaderActions } from "../src/renderer/src/features/sessions";
import { sessionState } from "./helpers/session";

// SSR normally reads the initial Zustand snapshot. Render the live store after each event instead.
vi.mock("../src/renderer/src/app/store", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/renderer/src/app/store")>();
	const store = actual.usePiStore;
	return {
		usePiStore: Object.assign(
			<T>(selector: (state: ReturnType<typeof store.getState>) => T) => selector(store.getState()),
			store,
		),
	};
});

const session = sessionState("/a.jsonl", { messageCount: 2 });
const ready = { status: "ready", sessionKey: "active", state: session };
const restartAgent = vi.fn();
const pill = () => renderToStaticMarkup(createElement(StatusPill));
const title = () =>
	renderToStaticMarkup(
		createElement(Titlebar, {
			sidebarCollapsed: false,
			rightbarCollapsed: false,
			toggleSidebar: vi.fn(),
			toggleRightbar: vi.fn(),
			onSearch: vi.fn(),
			onNavigate: vi.fn(),
		}),
	);

beforeEach(() => {
	restartAgent.mockReset().mockResolvedValue(ready);
	vi.stubGlobal("window", { pi: { restartAgent } });
	usePiStore.setState({
		...usePiStore.getInitialState(),
		status: "ready",
		activeSessionKey: "active",
		activePath: session.sessionFile,
		session,
		refreshDetails: vi.fn(),
		refreshSessions: vi.fn(),
		refreshState: vi.fn(),
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("session controls", () => {
	it.each(["pi", "opencode", "codex"] as const)(
		"shows recovery instructions when an empty %s session stops",
		(activeHarness) => {
			usePiStore.setState({ activeHarness, activePath: undefined, session: null });
			usePiStore.getState().handleStatus({ status: "stopped", sessionKey: "active" });
			const html = renderToStaticMarkup(createElement(TranscriptView));
			expect(html).toContain(t("error.agentStopped"));
			expect(html).toContain(t("error.agentStoppedHint"));
		},
	);

	it("starts an unseen session with a fresh throughput estimate", () => {
		usePiStore.setState({ charsPerToken: 1.5, liveRate: 120 });
		usePiStore.getState().activateSession("unseen");
		expect(usePiStore.getState().charsPerToken).toBe(usePiStore.getInitialState().charsPerToken);
		expect(usePiStore.getState().liveRate).toBeUndefined();
	});

	it("preserves OpenCode turn throughput during a pane switch", async () => {
		const other = { status: "ready", sessionKey: "b", sessionPath: "/b.jsonl", state: sessionState("/b.jsonl") };
		vi.stubGlobal("window", {
			pi: {
				readSessionMessages: vi.fn().mockResolvedValue([]),
				openBackground: vi.fn().mockResolvedValue(other),
				switchSession: vi
					.fn()
					.mockResolvedValueOnce(other)
					.mockResolvedValueOnce({
						...ready,
						sessionPath: "/a.jsonl",
						harnessId: "opencode",
					}),
			},
		});
		const { addSplitPane, focusSplitPane, handleEvent } = usePiStore.getState();
		await addSplitPane("/b.jsonl");
		const target = { sessionKey: "active", sessionPath: "/a.jsonl" };
		handleEvent({ ...target, type: "turn_start" }, 1000);
		handleEvent(
			{
				...target,
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(480) },
			},
			1500,
		);
		const switching = focusSplitPane("/b.jsonl");
		await switching;
		handleEvent(
			{
				...target,
				type: "response_usage",
				steps: [{ back: 0, streamedOutput: 120, durationMs: 2000 }],
			},
			4000,
		);
		expect(usePiStore.getState().liveRate).toBeUndefined();
		expect(usePiStore.getState().extraPanes[0]?.view.rate).toBe(60);
		await focusSplitPane("/a.jsonl");
		const state = usePiStore.getState();
		expect(state.ttft).toBe(500);
		expect(state.liveRate).toBe(60);
		expect(state.charsPerToken).toBeCloseTo(3.8);
		expect(state.rateDetails).toEqual({ tokens: 120, durationMs: 2000 });
	});

	it("keeps the run clock through compaction, drops it at idle and starts fresh", () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
		const { handleEvent } = usePiStore.getState();
		handleEvent({ type: "agent_start", sessionKey: "active" });
		now.mockReturnValue(17_000);
		expect(pill()).toContain("进行中<span>00:16</span>");
		usePiStore.setState({ session: { ...session, isStreaming: true, isCompacting: true } });
		expect(pill()).toContain("正在压缩上下文<span>00:16</span>");
		usePiStore.setState({ session: { ...session, isStreaming: true } });
		now.mockReturnValue(3_724_000);
		expect(pill()).toContain("1:02:03");
		handleEvent({ type: "agent_settled", sessionKey: "active" });
		expect(pill()).toContain("空闲");
		expect(pill()).not.toContain("1:02:03");
		handleEvent({ type: "agent_start", sessionKey: "active" });
		expect(pill()).toContain("00:00");
	});

	it("disables navigation arrows without a tooltip when there is no destination", () => {
		const arrows = title().match(/<button[^>]*aria-label="最近浏览 · [上下]一个会话"[^>]*>/g) ?? [];
		expect(arrows).toHaveLength(2);
		for (const arrow of arrows) {
			expect(arrow).toContain("disabled");
			expect(arrow).not.toContain("title=");
		}
	});

	it("puts restart directly before the workspace panel and only targets the active session", async () => {
		usePiStore.setState({ runningSessions: { "/b.jsonl": true }, widgets: { old: ["stale"] } });
		const actions = title().split("titlebar-end")[1] ?? "";
		const labels = [...actions.matchAll(/aria-label="([^"]+)"/g)].map((match) => match[1]);
		expect(labels.slice(0, 2)).toEqual(["重新加载配置", "收起右侧栏"]);
		expect(actions).toContain('title="重新加载配置"');
		const { restartAgent: restart, items } = usePiStore.getState();
		const pending = restart();
		expect(usePiStore.getState().status).toBe("starting");
		await restart();
		await pending;
		expect(restartAgent).toHaveBeenCalledExactlyOnceWith("active");
		const state = usePiStore.getState();
		expect(state.status).toBe("ready");
		expect(state.items).toBe(items);
		expect(state.widgets).toEqual({});
		expect(state.refreshDetails).toHaveBeenCalledOnce();
		expect(state.notices.at(-1)).toMatchObject({ level: "success", message: "已重新加载配置" });
	});

	it.each([{ isStreaming: true }, { isCompacting: true }, { pendingMessageCount: 1 }])(
		"blocks restart while pi is busy %o",
		async (busy) => {
			usePiStore.setState({ session: { ...session, ...busy } });
			expect(title()).toMatch(/aria-label="重新加载配置"[^>]+disabled/);
			await usePiStore.getState().restartAgent();
			expect(restartAgent).not.toHaveBeenCalled();
		},
	);

	it("guards the gap between a prompt submission and agent_start", async () => {
		usePiStore.setState({ items: [{ kind: "user", id: "pending", timestamp: 1, streaming: true }] });
		await usePiStore.getState().restartAgent();
		expect(restartAgent).not.toHaveBeenCalled();
	});

	it("tracks the new reserved file after restarting an untouched session", async () => {
		usePiStore.setState({ blankSessionPath: "/a.jsonl", session: sessionState("/a.jsonl") });
		restartAgent.mockResolvedValueOnce({ ...ready, state: sessionState("/new.jsonl") });
		await usePiStore.getState().restartAgent();
		expect(usePiStore.getState()).toMatchObject({ activePath: "/new.jsonl", blankSessionPath: "/new.jsonl" });
	});

	it("restores the original controls if pi refuses and leaves a different session alone", async () => {
		restartAgent.mockRejectedValueOnce(new Error("busy"));
		usePiStore.setState({ widgets: { previous: ["text"] } });
		await usePiStore.getState().restartAgent();
		expect(usePiStore.getState()).toMatchObject({ status: "ready", opening: null, widgets: { previous: ["text"] } });
		expect(usePiStore.getState().notices.at(-1)?.level).toBe("error");
		const pending = usePiStore.getState().restartAgent();
		usePiStore.setState({
			activeSessionKey: "other",
			session: sessionState("/b.jsonl"),
			status: "ready",
			opening: null,
		});
		await pending;
		expect(usePiStore.getState().session?.sessionFile).toBe("/b.jsonl");
	});
});

it.each(["pi", "opencode", "codex"] as const)(
	"waits for one full second of %s output before showing a rate",
	(activeHarness) => {
		const metrics = () => renderToStaticMarkup(createElement(StatusMetrics));
		usePiStore.setState({ activeHarness });
		const { handleEvent } = usePiStore.getState();
		const text = (at: number) =>
			handleEvent(
				{
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a".repeat(35) },
				},
				at,
			);
		handleEvent({ type: "agent_start" }, 1000);
		handleEvent({ type: "turn_start" }, 1000);
		text(2000);
		text(2150);
		expect(metrics()).not.toContain("tok/s");
		text(2300);
		text(2999);
		expect(metrics()).not.toContain("tok/s");
		text(3000);
		expect(metrics()).toContain(">40 tok/s<");
		expect(usePiStore.getState().ttft).toBe(1000);
		handleEvent({ type: "response_usage" }, 3100);
		expect(metrics()).not.toContain("tok/s");
		text(8500);
		expect(metrics()).not.toContain("tok/s");
	},
);

it.each(["pi", "opencode", "claude", "gemini", "codex"] as const)(
	"shows latency and rate readings only when speed is available for %s",
	(activeHarness) => {
		const metrics = () => renderToStaticMarkup(createElement(StatusMetrics));
		usePiStore.setState({ activeHarness });
		expect(metrics()).toBe("");
		usePiStore.setState({ liveRate: 42 });
		expect(metrics()).not.toContain('data-metric="ttft"');
		expect(metrics()).toMatch(/data-metric="rate"[^>]*><svg/);
		expect(metrics()).toContain(">42 tok/s<");
		expect(metrics()).not.toContain("≈");
		vi.spyOn(Date, "now").mockReturnValue(5000);
		usePiStore.setState({ rateStartedAt: 4200 });
		// Without a speed reading, metrics stay hidden (no dangling latency-only badge).
		expect(metrics()).toBe("");
		usePiStore.setState({ ttft: 800, liveRate: 60.5, rateDetails: { tokens: 121, durationMs: 2000 } });
		expect(metrics()).toContain(">0.8 s<");
		expect(metrics()).toContain(">61 tok/s<");
		expect(metrics()).toContain("2.000");
		usePiStore.getState().handleEvent({ type: "agent_start" });
		expect(usePiStore.getState().rateDetails).toBeUndefined();
		expect(metrics()).toBe("");
	},
);

it("shows the last OpenCode call during tools and updates an open usage card", () => {
	const path = "acp://opencode/ses_live";
	usePiStore.setState({ activePath: path, activeHarness: "opencode", session: sessionState(path) });
	const { handleEvent } = usePiStore.getState();
	const metrics = () => renderToStaticMarkup(createElement(StatusMetrics));
	handleEvent({ type: "agent_start" }, 1000);
	handleEvent({ type: "turn_start" }, 1000);
	const think = (at: number, contentIndex: number, chars: number) =>
		handleEvent(
			{
				type: "message_update",
				assistantMessageEvent: { type: "thinking_delta", contentIndex, delta: "a".repeat(chars) },
			},
			at,
		);
	think(2000, 0, 35);
	think(3000, 0, 350);
	handleEvent(
		{
			type: "message_update",
			assistantMessageEvent: { type: "toolcall_start", toolName: "shell", id: "t", contentIndex: 1 },
		},
		3000,
	);
	handleEvent({ type: "response_usage" }, 3000);
	expect(metrics()).toContain("100 tok/s");
	const stats = {
		sessionId: "ses_live",
		sessionFile: path,
		userMessages: 1,
		assistantMessages: 0,
		toolCalls: 1,
		totalMessages: 1,
		cost: 0,
		tokens: { input: 500, output: 240, cacheRead: 9000, cacheWrite: 0, total: 9740 },
		contextUsage: { tokens: 4500, contextWindow: null, percent: null },
		lastResponse: { tokens: 240, durationMs: 2000 },
	};
	const update = { type: "session_stats" as const, sessionPath: path, sessionKey: "active", stats };
	handleEvent(update, 45000);
	expect(metrics()).toContain("120 tok/s");
	expect(metrics()).toContain("2.000");
	expect(renderToStaticMarkup(createElement(SessionHeaderActions, {}))).toContain("上下文已用 4,500");
	const card = () => renderToStaticMarkup(createElement(UsagePanel));
	expect(card()).toContain("9,740");
	expect(card()).toContain("120 tok/s");
	think(47000, 2, 35);
	expect(metrics()).toContain("120 tok/s");
	think(48000, 2, 175);
	expect(metrics()).toContain("50 tok/s");
	handleEvent(
		{
			...update,
			stats: {
				...stats,
				tokens: { ...stats.tokens, total: 10000 },
				contextUsage: { tokens: 4500, contextWindow: 10000, percent: 45 },
			},
		},
		48500,
	);
	expect(metrics()).toContain("50 tok/s");
	expect(renderToStaticMarkup(createElement(SessionHeaderActions, {}))).toContain("45%");
	expect(card()).toContain("10,000");
	handleEvent({ type: "agent_start" }, 49000);
	expect(metrics()).not.toContain("tok/s");
});

const liveStats = {
	sessionFile: session.sessionFile,
	sessionId: session.sessionId,
	userMessages: 1,
	assistantMessages: 1,
	toolCalls: 1,
	totalMessages: 2,
	cost: 0,
	tokens: { input: 1200, output: 100, cacheRead: 5000, cacheWrite: 0, total: 6300 },
	contextUsage: { tokens: 3100, contextWindow: null, percent: null },
};
const panel = () => renderToStaticMarkup(createElement(UsagePanel));
const speed = () => renderToStaticMarkup(createElement(StatusMetrics));

it.each(["pi", "opencode", "codex"] as const)(
	"keeps the last rate across a tool wait and a burst for %s",
	(activeHarness) => {
		usePiStore.setState({ activeHarness, refreshStats: vi.fn() });
		const { handleEvent } = usePiStore.getState();
		const usage = {
			input: 1200,
			output: 100,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 1300,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		const message = {
			role: "assistant" as const,
			content: [],
			api: activeHarness,
			provider: "test",
			model: "test",
			timestamp: 1000,
			usage,
			stopReason: "toolUse",
		};
		const tool = (at: number, id: string) => {
			handleEvent(
				{
					type: "message_update",
					assistantMessageEvent: { type: "toolcall_start", toolName: "shell", id, contentIndex: 1 },
				},
				at,
			);
			if (activeHarness === "pi") handleEvent({ type: "message_end", message }, at);
			else handleEvent({ type: "response_usage", streamedOutput: activeHarness === "codex" ? 100 : undefined }, at);
			handleEvent({ type: "tool_execution_start", toolCallId: id, toolName: "shell", args: {} }, at);
		};
		handleEvent({ type: "agent_start" }, 1000);
		handleEvent({ type: "turn_start" }, 1000);
		handleEvent({ type: "message_start", message }, 1900);
		for (const [at, chars] of [
			[2000, 35],
			[3000, 350],
		] as const) {
			handleEvent(
				{
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: "x".repeat(chars), contentIndex: 0 },
				},
				at,
			);
		}
		tool(3000, "first");
		expect(speed()).toContain(">100 tok/s<");
		expect(panel()).toContain("等待内核上报用量");
		expect(panel()).toContain(">100 tok/s<");
		handleEvent({ type: "session_stats", sessionKey: "active", stats: liveStats }, 4000);
		if (activeHarness === "pi") {
			handleEvent({ type: "turn_start" }, 35000);
			handleEvent({ type: "message_start", message }, 36000);
		}
		expect(speed()).toContain(">100 tok/s<");
		// A buffered response can arrive in several batches and still be too short to time.
		for (const at of [39001, 39200, 39400, 39600, 39800]) {
			handleEvent(
				{
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "x".repeat(700) },
				},
				at,
			);
			expect(speed()).toContain(">100 tok/s<");
		}
		tool(40000, "second");
		expect(speed()).toContain(">100 tok/s<");
		expect(panel()).toContain(">100 tok/s<");
		expect(panel()).toContain("6,300");
		expect(renderToStaticMarkup(createElement(SessionHeaderActions, {}))).toContain("上下文已用 3,100");
		handleEvent({ type: "agent_start" }, 41000);
		expect(speed()).not.toContain("tok/s");
		expect(panel()).not.toContain("tok/s");
	},
);

it.each(["pi", "opencode", "codex"] as const)(
	"only restores a saved speed with a native measurement for %s",
	(activeHarness) => {
		const lastResponse = activeHarness === "opencode" ? { tokens: 132, durationMs: 2000 } : undefined;
		usePiStore.setState({ activeHarness, stats: { ...liveStats, lastResponse } });
		expect(panel()).toContain("6,300");
		for (const view of [speed(), panel()]) {
			if (lastResponse) expect(view).toContain("66 tok/s");
			else expect(view).not.toContain("tok/s");
		}
	},
);

it("does not overwrite a pushed usage snapshot with a pending session read", async () => {
	vi.stubGlobal("window", {
		pi: { getSessionStats: vi.fn().mockResolvedValue({ ...liveStats, contextUsage: undefined }) },
	});
	const { refreshStats, handleEvent } = usePiStore.getState();
	const pending = refreshStats();
	handleEvent({ type: "session_stats", sessionKey: "active", stats: liveStats });
	await pending;
	expect(usePiStore.getState().stats).toBe(liveStats);
});

it("ignores short native readings during tools and after reopening history", () => {
	const stats = { ...liveStats, lastResponse: { tokens: 800, durationMs: 999 } };
	usePiStore.setState({ activeHarness: "opencode", stats });
	expect(speed()).not.toContain("tok/s");
	expect(panel()).not.toContain("tok/s");
	expect(panel()).toContain("6,300");
	const { handleEvent } = usePiStore.getState();
	handleEvent({ type: "agent_start" }, 1000);
	handleEvent({ type: "response_usage" }, 2000);
	handleEvent({ type: "session_stats", sessionKey: "active", stats }, 3000);
	expect(usePiStore.getState().liveRate).toBeUndefined();
	expect(speed()).not.toContain("tok/s");
	handleEvent(
		{
			type: "session_stats",
			sessionKey: "active",
			stats: { ...stats, lastResponse: { tokens: 60, durationMs: 1000 } },
		},
		4000,
	);
	expect(speed()).toContain("60 tok/s");
	handleEvent({ type: "session_stats", sessionKey: "active", stats }, 5000);
	expect(panel()).toContain("60 tok/s");
});
