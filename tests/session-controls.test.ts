import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePiStore } from "../src/renderer/src/app/store";
import { Titlebar } from "../src/renderer/src/app/Titlebar";
import { StatusMetrics, StatusPill } from "../src/renderer/src/features/status";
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
	"shows a steady short %s stream before usage arrives and hides stale speeds",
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
		expect(metrics()).toContain(">67 tok/s<");
		expect(usePiStore.getState().ttft).toBe(1000);
		handleEvent({ type: "response_usage" }, 2400);
		expect(metrics()).not.toContain("tok/s");
		text(8500);
		expect(metrics()).not.toContain("tok/s");
	},
);

it.each(["pi", "opencode", "claude", "gemini", "codex"] as const)(
	"shows only available latency and rate readings for %s",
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
		expect(metrics()).toMatch(/data-metric="ttft"[^>]*><svg/);
		expect(metrics()).toContain(">0.8 s<");
		expect(metrics()).not.toContain('data-metric="rate"');
		usePiStore.setState({ ttft: 800, liveRate: 60.5, rateDetails: { tokens: 121, durationMs: 2000 } });
		expect(metrics()).toContain(">0.8 s<");
		expect(metrics()).toContain(">61 tok/s<");
		expect(metrics()).toContain("2.000");
		usePiStore.getState().handleEvent({ type: "agent_start" });
		expect(usePiStore.getState().rateDetails).toBeUndefined();
		expect(metrics()).toBe("");
	},
);
