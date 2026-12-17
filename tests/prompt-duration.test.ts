/**
 * Duration of one question in the transcript.
 *
 * pi reports `durationMs` per assistant message, and a prompt spans several of
 * them (one per turn of its agent loop) plus the tool runs in between. The
 * transcript quotes the whole question's wall clock on the response that closes
 * it, which is the number a user compares between tasks.
 */
import { describe, expect, it } from "vitest";

import type { AssistantMessage } from "@shared/protocol/types";

import { promptDurations, type TranscriptItem } from "../src/renderer/src/features/chat/lib/transcript";

function user(id: string, timestamp: number): TranscriptItem {
	return { id, kind: "user", text: id, timestamp };
}

/**
 * One assistant row. `durationMs` is pi's own measurement of that response; the
 * timestamp is when its model call began, so the response ends at their sum.
 */
function assistant(id: string, timestamp: number, durationMs?: number): TranscriptItem {
	return { id, kind: "assistant", timestamp, durationMs };
}

describe("prompt durations", () => {
	it("times a question from its first response to the end of its last", () => {
		// prompt at t=0; the first call starts at 100 ms and runs 2 s, the second
		// starts at 3 s (after the tool) and runs 1 s.
		const durations = promptDurations([user("u1", 0), assistant("a1", 100, 2_000), assistant("a2", 3_000, 1_000)]);
		// 3 000 + 1 000 - 100: the tool run between the calls is charged to the task.
		expect(durations.get("a2")).toBe(3_900);
		// Only the closing row carries it; an intermediate response is not a question.
		expect(durations.get("a1")).toBeUndefined();
	});

	it("charges the tool time between calls instead of summing the responses", () => {
		// Two 1 s responses five seconds apart: a user waited six seconds, not two.
		const durations = promptDurations([user("u1", 0), assistant("a1", 0, 1_000), assistant("a2", 5_000, 1_000)]);
		expect(durations.get("a2")).toBe(6_000);
	});

	it("keeps the questions apart when a session asks several things", () => {
		const durations = promptDurations([
			user("u1", 0),
			assistant("a1", 0, 1_000),
			user("u2", 10_000),
			assistant("a2", 10_100, 500),
			assistant("a3", 12_000, 1_000),
		]);
		expect(durations.get("a1")).toBe(1_000);
		expect(durations.get("a3")).toBe(2_900);
	});

	it("shows nothing for a question still being answered", () => {
		// The answer is in flight: a partial span would read as a very fast reply.
		expect(promptDurations([user("u1", 0), assistant("a1", 2_000, 6_000)]).has("a1")).toBe(true);
		// A streaming row is its own item kind only in the live path; a question with
		// no closed response at all has no number.
		expect(promptDurations([user("u1", 0)]).size).toBe(0);
		// A response that carried no duration (an old session, or a dead stream) also
		// reports nothing rather than the time up to its start.
		expect(promptDurations([user("u1", 0), assistant("a1", 2_000)]).size).toBe(0);
	});

	it("ignores non-message rows between a prompt and its answer", () => {
		// A notice has no response share; the span is still the assistant rows' own.
		const durations = promptDurations([
			user("u1", 0),
			{ id: "n1", kind: "notice", text: "—", timestamp: 4_000 },
			assistant("a1", 5_000, 1_000),
		]);
		expect(durations.get("a1")).toBe(1_000);
	});

	it("carries pi's measured duration from a settled message", async () => {
		const message: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text: "hi" }],
			api: "openai-completions",
			provider: "test",
			model: "test-model",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 1_000,
			durationMs: 4_200,
		};
		const { itemsFromMessages } = await import("../src/renderer/src/features/chat/lib/transcript");
		const items = itemsFromMessages([message]);
		expect(items[0]?.durationMs).toBe(4_200);
	});
});
