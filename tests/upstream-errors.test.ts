/**
 * Upstream failures must reach the user.
 *
 * Two channels used to be silent: a provider error that killed the stream
 * vanished in the reducer's default branch, and stderr a healthy pi printed
 * was only ever shown as the tail of a later crash report. Now the stream
 * error stays with the message it killed — live and once it settles — and
 * stderr lines surface as they happen.
 */
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePiStore } from "../src/renderer/src/app/store";
import type { AgentEvent, AssistantMessage } from "../src/shared/protocol/types";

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

const assistant: AssistantMessage = {
	role: "assistant",
	content: [],
	api: "openai-completions",
	provider: "test",
	model: "test-model",
	usage: {
		input: 10,
		output: 5,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 15,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
	},
	stopReason: "stop",
	timestamp: 1_700_000_000_000,
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.notify.mockResolvedValue(undefined);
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
		items: [],
		streaming: null,
		notices: [],
	});
});

function handle(events: AgentEvent[]): void {
	for (const event of events) usePiStore.getState().handleEvent(event);
}

describe("stream errors", () => {
	it("keeps the provider error with the partial message it killed", () => {
		handle([
			{ type: "message_start", message: assistant },
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial" } },
			{
				type: "message_update",
				assistantMessageEvent: { type: "error", reason: "provider_error", error: "429 rate limited" },
			},
		]);

		// Live: the error is on screen while the run is still nominally going.
		expect(usePiStore.getState().streaming?.streamError).toBe("429 rate limited");

		handle([{ type: "agent_settled" }]);

		// Settled without a message_end: the flushed message explains itself.
		const settled = usePiStore.getState().items.at(-1);
		expect(settled?.kind).toBe("assistant");
		expect(settled?.text).toBe("partial");
		expect(settled?.errorMessage).toBe("429 rate limited");
		expect(settled?.stopReason).toBe("error");
		expect(usePiStore.getState().streaming).toBeNull();
	});

	it("shows a stream error even when no output arrived", () => {
		handle([
			{ type: "message_start", message: assistant },
			{ type: "message_update", assistantMessageEvent: { type: "error", reason: "connection closed" } },
		]);

		expect(usePiStore.getState().streaming?.streamError).toBe("connection closed");
		expect(usePiStore.getState().items).toEqual([]);
	});
});

describe("stderr notices", () => {
	it("presents an upstream stderr line as it happens", () => {
		usePiStore.getState().handleStderr({ sessionKey: "k-a", sessionPath: "/a.jsonl", line: "provider auth failed" });

		const notice = usePiStore.getState().notices.at(-1);
		expect(notice?.level).toBe("error");
		expect(notice?.message).toBe("上游报错");
		expect(notice?.detail).toBe("provider auth failed");
	});

	it("subscribes the app to stderr when it starts", () => {
		// A wiring rule: initialize registers the listener, or the lines the main
		// process forwards land nowhere.
		const source = readFileSync("src/renderer/src/app/store-lifecycle.ts", "utf8");
		expect(source).toContain("bridge.onStderr(");
	});

	it("strips ANSI codes, ignores blank lines, and coalesces stderr bursts into one notice", () => {
		usePiStore
			.getState()
			.handleStderr({ sessionKey: "k-a", sessionPath: "/a.jsonl", line: "\u001b[2m   \u001b[0m\r\n" });
		expect(usePiStore.getState().notices).toEqual([]);

		usePiStore.getState().handleStderr({
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			line: "\u001b[2m14:41:24\u001b[0m \u001b[31mERROR\u001b[0m first issue",
		});
		usePiStore.getState().handleStderr({
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			line: "\u001b[2m14:41:24\u001b[0m \u001b[31mERROR\u001b[0m second issue",
		});
		// Duplicate line should not be appended twice.
		usePiStore.getState().handleStderr({
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			line: "14:41:24 ERROR second issue",
		});

		const notices = usePiStore.getState().notices;
		expect(notices).toHaveLength(1);
		expect(notices[0]?.level).toBe("error");
		expect(notices[0]?.message).toBe("上游报错");
		expect(notices[0]?.detail).toBe("14:41:24 ERROR first issue\n14:41:24 ERROR second issue");
	});
});
