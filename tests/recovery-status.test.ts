/**
 * What the renderer does while a crash recovery runs.
 *
 * The main process replaces a crashed pi behind the same session key; the
 * statuses it announces drive the pill ("resuming"), and notices tell the user
 * why the conversation is picking itself up — and, when recovery gives up,
 * that the session must be reopened by hand. Background sessions recover
 * quietly: only the open one may move the status bar.
 */
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePiStore } from "../src/renderer/src/app/store";
import type { PiStatusPayload } from "../src/shared/protocol/types";

const bridge = {
	notify: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	listSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	getProjectTrust: vi.fn(),
	start: vi.fn(),
};

const crashed: PiStatusPayload = {
	status: "reconnecting",
	message: "pi exited with code 1",
	sessionKey: "k-a",
	sessionPath: "/a.jsonl",
};

const restored = {
	status: "ready" as const,
	sessionKey: "k-a",
	sessionPath: "/a.jsonl",
	state: {
		sessionId: "a",
		sessionFile: "/a.jsonl",
		thinkingLevel: "off" as const,
		isStreaming: false,
		isCompacting: false,
		autoCompactionEnabled: true,
		messageCount: 4,
		pendingMessageCount: 0,
	},
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.listSessions.mockResolvedValue([]);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
	usePiStore.setState({
		cwd: "/w",
		activeSessionKey: "k-a",
		activePath: "/a.jsonl",
		status: "ready",
		session: null,
		notices: [],
	});
});

describe("recovery statuses", () => {
	it("labels the resumption while the replacement process boots", () => {
		usePiStore.getState().handleStatus(crashed);

		const state = usePiStore.getState();
		expect(state.status).toBe("reconnecting");
		expect(state.opening).toBeNull();
		expect(state.notices.at(-1)?.level).toBe("warning");
		expect(state.notices.at(-1)?.message).toBe("pi 异常退出，正在自动接续会话");
		expect(state.notices.at(-1)?.detail).toBe("pi exited with code 1");

		// Static markup reads the store's initial snapshot, so the pill's own
		// label is a source rule: the status must map to its message key or the
		// pill falls back to "idle" without any test noticing.
		const source = readFileSync("src/renderer/src/features/status/components/StatusPill.tsx", "utf8");
		expect(source).toContain('reconnecting: "status.reconnecting"');
	});

	it("closes a finished recovery with the restored session", () => {
		usePiStore.getState().handleStatus(crashed);
		usePiStore.getState().handleStatus(restored);

		const state = usePiStore.getState();
		expect(state.status).toBe("ready");
		expect(state.session?.sessionFile).toBe("/a.jsonl");
		expect(state.notices.at(-1)?.level).toBe("info");
		expect(state.notices.at(-1)?.message).toBe("pi 已重启，会话已恢复");
	});

	it("says the session is stranded when recovery gives up", () => {
		usePiStore.getState().handleStatus(crashed);
		usePiStore.getState().handleStatus({
			...crashed,
			status: "stopped",
			message: "pi exited with code 1; automatic recovery gave up after 3 attempts",
		});

		const state = usePiStore.getState();
		expect(state.status).toBe("stopped");
		expect(state.notices.at(-1)?.level).toBe("warning");
		expect(state.notices.at(-1)?.message).toBe("无法自动恢复 pi，请重新打开会话以继续");
	});

	it("recovers a background session without touching the open one", () => {
		usePiStore.getState().handleStatus({ ...crashed, sessionKey: "k-b", sessionPath: "/b.jsonl" });

		const state = usePiStore.getState();
		expect(state.status).toBe("ready");
		expect(state.notices).toEqual([]);
	});

	it("labels the resumption in both languages", async () => {
		const { translate } = await import("../src/renderer/src/i18n/messages");
		expect(translate("zh", "status.reconnecting")).toBe("正在接续…");
		expect(translate("en", "status.reconnecting")).toBe("resuming…");
	});
});
