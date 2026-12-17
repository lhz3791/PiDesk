/**
 * The run timer shown beside the throughput readings.
 *
 * A task is measured from pi's `agent_start` to its `agent_settled`, so a turn of
 * several tool and model calls reads as one length. The store keeps the marks;
 * the formatting and the elapsed arithmetic are pure and tested here too.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent } from "@shared/protocol/types";

import { formatRunClock, formatSeconds, runElapsedMs } from "../src/renderer/src/features/chat/lib/throughput";

beforeEach(() => {
	(globalThis as unknown as { window: unknown }).window = {
		pi: {
			getState: vi.fn(async () => ({
				sessionId: "a",
				sessionFile: "/a.jsonl",
				thinkingLevel: "off",
				isStreaming: false,
				isCompacting: false,
				autoCompactionEnabled: true,
				messageCount: 1,
				pendingMessageCount: 0,
			})),
			getSessionStats: vi.fn(async () => null),
			getLiveSessions: vi.fn(async () => []),
			listSessions: vi.fn(async () => []),
			listArchivedSessions: vi.fn(async () => []),
		},
	};
});

async function freshStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	store.setState({ activeSessionKey: "k-a", activePath: "/a.jsonl", cwd: "/w", status: "ready" });
	return store;
}

describe("run timer", () => {
	it("counts a run from its start to its settle, then stops", async () => {
		const store = await freshStore();
		let now = 1_000;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => now);

		store.getState().handleEvent({ type: "agent_start", sessionKey: "k-a", sessionPath: "/a.jsonl" } as AgentEvent);
		expect(store.getState().runStartedAt).toBe(1_000);
		expect(store.getState().runSettledAt).toBeUndefined();

		// The run stays open across messages and tool calls: only the settle ends it.
		now = 61_000;
		store.getState().handleEvent({ type: "agent_settled", sessionKey: "k-a", sessionPath: "/a.jsonl" } as AgentEvent);
		expect(store.getState().runSettledAt).toBe(61_000);
		expect(runElapsedMs(store.getState().runStartedAt, store.getState().runSettledAt, 99_000)).toBe(60_000);

		// A new run restarts the clock instead of adding to the previous length.
		now = 70_000;
		store.getState().handleEvent({ type: "agent_start", sessionKey: "k-a", sessionPath: "/a.jsonl" } as AgentEvent);
		expect(store.getState().runStartedAt).toBe(70_000);
		expect(store.getState().runSettledAt).toBeUndefined();

		spy.mockRestore();
	});

	it("keeps a settled run's length out of a view that never saw its start", async () => {
		const store = await freshStore();
		// A run that began before this view listened has no start to subtract, so a
		// settle must not invent one and show a length measured from nothing.
		store.getState().handleEvent({ type: "agent_settled", sessionKey: "k-a", sessionPath: "/a.jsonl" } as AgentEvent);
		expect(store.getState().runStartedAt).toBeUndefined();
		expect(store.getState().runSettledAt).toBeUndefined();
		expect(runElapsedMs(undefined, undefined, 5_000)).toBeUndefined();
	});

	it("measures a run in flight against the current clock", () => {
		expect(runElapsedMs(1_000, undefined, 4_500)).toBe(3_500);
		// A settled run keeps its own end, whatever the clock says now.
		expect(runElapsedMs(1_000, 9_000, 99_000)).toBe(8_000);
		expect(runElapsedMs(9_000, undefined, 1_000)).toBeUndefined();
	});

	it("formats the run clock with a padded seconds field", () => {
		// The width must not change every second: the readings beside it would shift.
		expect(formatRunClock(7_400)).toBe("0:07");
		expect(formatRunClock(64_000)).toBe("1:04");
		expect(formatRunClock(3_723_000)).toBe("1:02:03");
		expect(formatRunClock(undefined)).toBeUndefined();
	});

	it("rolls a long duration over into hours instead of minutes", () => {
		expect(formatSeconds(125_000)).toBe("2m 5s");
		expect(formatSeconds(3_723_000)).toBe("1h 02m");
	});
});
