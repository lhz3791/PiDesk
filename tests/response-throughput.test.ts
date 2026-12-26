import { describe, expect, it } from "vitest";
import type { AgentEvent, AssistantMessage } from "@shared/protocol/types";
import { usePiStore } from "../src/renderer/src/app/store";
import { currentRate, reduceEvent } from "../src/renderer/src/features/chat/model";
import { foldTimingEvent } from "../src/renderer/src/features/chat/timing";
import { foldPaneEvent, viewFromTranscript } from "../src/renderer/src/features/split/model";

const message: AssistantMessage = {
	role: "assistant",
	api: "codex-app-server",
	provider: "openai",
	model: "test",
	content: [],
	usage: {
		input: 200,
		output: 300,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 500,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	timestamp: 1,
	stopReason: "stop",
};

function samples(start = message, sessionPath?: string) {
	let state = { ...usePiStore.getInitialState(), rateStartedAt: 1000 };
	let pane = viewFromTranscript([], "zh");
	function send(event: AgentEvent, now: number) {
		if (sessionPath) event = { ...event, sessionPath };
		const reduction = reduceEvent(event, state.streaming);
		const streaming = reduction.streaming === undefined ? state.streaming : reduction.streaming;
		state = { ...state, ...foldTimingEvent(event, state, streaming, now), streaming };
		pane = foldPaneEvent(pane, event, now);
	}
	send({ type: "message_start", message: start }, 3900);
	return {
		send,
		text(now: number, contentIndex: number, chars: number) {
			send(
				{
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", contentIndex, delta: "a".repeat(chars) },
				},
				now,
			);
		},
		check(rate: number) {
			expect(state.liveRate).toBe(rate);
			expect(pane.rate).toBe(rate);
			expect(state.ttft).toBe(2900);
		},
		state: () => state,
	};
}

describe("Per-response throughput", () => {
	it("times each response separately across tool waits and keeps the first wait intact", () => {
		const run = samples();
		run.text(3900, 0, 35);
		run.text(5900, 0, 315);
		run.send({ type: "tool_execution_start", toolCallId: "a", toolName: "bash", args: {} }, 5900);
		run.send({ type: "tool_execution_end", toolCallId: "a", toolName: "bash", isError: false, result: {} }, 35900);
		run.send({ type: "response_usage", streamedOutput: 100 }, 35900);
		run.check(50);
		run.text(40000, 2, 35);
		expect(run.state().rateSample?.tokens).toBe(10);
		run.check(50);
		run.text(42500, 2, 665);
		run.send({ type: "response_usage", streamedOutput: 200, sessionPath: "acp://codex/t" }, 44000);
		run.check(80);
		expect(run.state().sessionRates["acp://codex/t"]).toBe(80);
		expect(run.state().charsPerToken).toBeCloseTo(3.5);
		expect(run.state().streaming?.text).toHaveLength(1050);
		run.send({ type: "message_end", message }, 45000);
		run.check(80);
		expect(run.state().charsPerToken).toBeCloseTo(3.5);
	});

	it("keeps the last measurable speed when a later response arrives in one burst", () => {
		const run = samples();
		run.text(3900, 0, 35);
		run.text(5900, 0, 35);
		run.send({ type: "response_usage", streamedOutput: 50 }, 5900);
		run.check(25);
		run.text(50000, 1, 200);
		run.send({ type: "response_usage", streamedOutput: 250 }, 55000);
		run.send({ type: "message_end", message }, 55001);
		run.check(25);
	});
});

describe("pi RPC throughput", () => {
	const reply: AssistantMessage = {
		...message,
		api: "openai-completions",
		usage: { ...message.usage, output: 80, reasoning: 20, totalTokens: 280 },
	};

	it("excludes hidden reasoning and a delayed text_end from the rate without changing usage", () => {
		const run = samples(reply);
		run.text(3900, 0, 35);
		run.text(5100, 0, 175);
		run.send(
			{
				type: "message_update",
				assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "a".repeat(210) },
			},
			6200,
		);
		expect(run.state().lastTokenAt).toBe(5100);
		run.send({ type: "message_end", message: reply }, 6200);
		run.check(50);
		expect(run.state().charsPerToken).toBeCloseTo(3.5);
		expect(reply.usage.output).toBe(80);
	});

	it("counts streamed thinking but ignores late completion events for the same blocks", () => {
		const run = samples(reply);
		run.send(
			{
				type: "message_update",
				assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "a".repeat(70) },
			},
			3900,
		);
		run.text(5900, 1, 210);
		run.send(
			{
				type: "message_update",
				assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "a".repeat(70) },
			},
			7500,
		);
		run.send({ type: "message_update", assistantMessageEvent: { type: "done", reason: "stop" } }, 9000);
		run.send({ type: "message_end", message: reply }, 9000);
		run.check(40);
		expect(run.state().charsPerToken).toBeCloseTo(3.5);
	});

	it("does not time a reasoning summary supplied only at block end", () => {
		const run = samples(reply);
		run.send(
			{ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "summary" } },
			3900,
		);
		run.text(3900, 1, 10);
		run.text(5100, 1, 200);
		run.send({ type: "message_end", message: reply }, 5200);
		run.check(50);
		expect(run.state().charsPerToken).toBeCloseTo(3.5);
	});

	it("does not turn a buffered burst into a measurement when the closing event arrives later", () => {
		const run = samples(reply);
		run.text(3900, 0, 210);
		run.send(
			{
				type: "message_update",
				assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "a".repeat(210) },
			},
			5900,
		);
		run.send({ type: "message_end", message: reply }, 5900);
		expect(run.state().liveRate).toBeUndefined();
	});
});

describe("Buffered and partially visible output", () => {
	it("keeps the prior speed through an argument batch and the matching usage report", () => {
		const run = samples();
		run.text(3900, 0, 35);
		run.text(4900, 0, 175);
		run.check(50);
		run.send(
			{ type: "message_update", assistantMessageEvent: { type: "toolcall_progress", contentIndex: 1, chars: 14000 } },
			5900,
		);
		run.check(50);
		run.send({ type: "response_usage", streamedOutput: 4060 }, 6000);
		run.check(50);
	});

	it("does not time a large initial batch against the arrival of its trailing punctuation", () => {
		const run = samples();
		run.text(3900, 0, 14000);
		run.text(5000, 0, 1);
		run.send({ type: "response_usage", streamedOutput: 4001 }, 5010);
		expect(run.state().liveRate).toBeUndefined();
	});

	it("still measures sustained fast output across many distinct batches", () => {
		const run = samples();
		for (let i = 0; i <= 10; i++) run.text(3900 + i * 100, 0, 700);
		run.check(2000);
		run.send({ type: "response_usage", streamedOutput: 2200 }, 5100);
		run.check(2200);
	});

	it("recovers after a burst and ignores a block snapshot between deltas", () => {
		const run = samples();
		run.text(3900, 0, 35);
		run.text(4900, 0, 14000);
		expect(run.state().liveRate).toBeUndefined();
		// A final byte in the same batch must not carry the burst into the next window.
		run.text(4901, 0, 1);
		run.send(
			{
				type: "message_update",
				assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "a".repeat(30000) },
			},
			5100,
		);
		run.text(5900, 1, 174);
		run.check(50);
	});

	it("does not treat a Responses API reasoning summary as the hidden token stream", () => {
		const reply = {
			...message,
			api: "openai-codex-responses",
			usage: { ...message.usage, output: 4060, reasoning: 4000, totalTokens: 4260 },
		};
		const run = samples(reply);
		run.send(
			{ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan" } },
			3900,
		);
		run.text(5100, 1, 210);
		run.send({ type: "message_end", message: reply }, 5200);
		run.check(50);
		expect(reply.usage.output).toBe(4060);
	});

	it("ignores counts far beyond the observed output without training the estimator", () => {
		const run = samples();
		run.text(3900, 0, 35);
		run.text(4900, 0, 175);
		run.send({ type: "response_usage", streamedOutput: 4000 }, 5100);
		run.check(50);
		expect(run.state().charsPerToken).toBe(3.5);
	});
});

describe("OpenCode per-call calibration", () => {
	it("ignores short streams on both sides of an ACP tool boundary even with native counts", () => {
		const run = samples({ ...message, api: "acp" }, "acp://opencode/short");
		for (const now of [3900, 4000, 4100, 4200]) {
			run.send(
				{
					type: "message_update",
					assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "a".repeat(35) },
				},
				now,
			);
		}
		expect(run.state().liveRate).toBeUndefined();
		run.send({ type: "response_usage" }, 4300);
		run.text(14300, 2, 7);
		expect(currentRate(run.state().liveRate, run.state().rateSample)).toBeUndefined();
		run.text(14450, 2, 7);
		run.text(14600, 2, 14);
		expect(run.state().liveRate).toBeUndefined();
		run.send(
			{
				type: "response_usage",
				steps: [
					{ back: 0, streamedOutput: 9, durationMs: 300 },
					{ back: 1, streamedOutput: 24, durationMs: 300 },
				],
			},
			15000,
		);
		expect(run.state().liveRate).toBeUndefined();
		expect(run.state().rateDetails).toBeUndefined();
		expect(run.state().sessionRates["acp://opencode/short"]).toBeUndefined();
		expect(run.state().charsPerToken).toBe(3.5);
	});

	it("rejects short coalesced bursts, dominant batches and same-tick tool calls", () => {
		for (const chunks of [
			[
				[0, 35],
				[1, 35],
				[450, 35],
			],
			[
				[0, 70],
				[150, 7],
				[300, 7],
			],
			[
				[0, 7],
				[150, 7],
				[300, 700],
			],
			[
				[0, 35],
				[100, 35],
				[299, 35],
			],
		] as const) {
			const run = samples({ ...message, api: "acp" });
			for (const [ms, chars] of chunks) run.text(3900 + ms, 0, chars);
			expect(run.state().liveRate).toBeUndefined();
			run.send({ type: "response_usage" }, 4400);
			run.send(
				{
					type: "message_update",
					assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, toolName: "read", id: "t" },
				},
				6000,
			);
			run.send(
				{
					type: "response_usage",
					steps: [
						{ back: 0, streamedOutput: 80, durationMs: 14 },
						{ back: 1, streamedOutput: 20, durationMs: 450 },
					],
				},
				7000,
			);
			expect(run.state().liveRate).toBeUndefined();
		}
	});

	it("rejects native counts inconsistent with a steady stream of short text deltas", () => {
		const run = samples();
		for (let i = 0; i <= 10; i++) run.text(3900 + 100 * i, 0, 35);
		run.check(100);
		run.send({ type: "response_usage", steps: [{ back: 0, streamedOutput: 4000, durationMs: 1000 }] }, 5100);
		run.check(100);
		expect(run.state().rateDetails).toBeUndefined();
	});

	it("uses the most recent measurable native span when the final acknowledgement is buffered", () => {
		const run = samples();
		run.text(3900, 0, 35);
		run.text(4900, 0, 175);
		run.send({ type: "response_usage" }, 4900);
		run.text(35000, 1, 125);
		run.text(36500, 1, 475);
		run.send({ type: "response_usage" }, 37000);
		run.text(50000, 2, 10);
		run.send(
			{
				type: "response_usage",
				sessionPath: "acp://opencode/ses_a",
				steps: [
					{ back: 0, streamedOutput: 10, durationMs: 5 },
					{ back: 1, streamedOutput: 150, durationMs: 2000 },
					{ back: 2, streamedOutput: 60, durationMs: 1500 },
				],
			},
			50500,
		);
		run.send({ type: "message_end", message: { ...message, api: "acp" } }, 50501);
		run.check(75);
		expect(run.state().rateDetails).toEqual({ tokens: 150, durationMs: 2000 });
		expect(run.state().sessionRates["acp://opencode/ses_a"]).toBe(75);
		expect(run.state().charsPerToken).toBeCloseTo(3.8);
	});

	it("pairs sparse counts with their own arrivals, excluding the tool wait", () => {
		const run = samples();
		run.text(3900, 0, 70);
		run.text(5900, 0, 280);
		run.send({ type: "response_usage" }, 39900);
		run.send({ type: "response_usage" }, 40900);
		run.text(50000, 2, 35);
		run.send({ type: "response_usage", steps: [{ back: 2, streamedOutput: 180 }] }, 53000);
		run.check(90);
		expect(run.state().rateDetails).toEqual({ tokens: 180, durationMs: 2000 });
	});

	it("accepts native timing for a tool-only call without training on just the tool name", () => {
		const run = samples();
		run.send(
			{
				type: "message_update",
				assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, id: "a", toolName: "read" },
			},
			3900,
		);
		run.send({ type: "response_usage" }, 3900);
		run.send({ type: "response_usage", steps: [{ back: 1, streamedOutput: 300, durationMs: 2000 }] }, 40000);
		run.check(150);
		expect(run.state().charsPerToken).toBe(3.5);
	});

	it("rejects an implausible native spike and never reuses a previous prompt's windows", () => {
		const run = samples();
		run.text(3900, 0, 14000);
		run.send({ type: "response_usage" }, 4900);
		run.send({ type: "response_usage", steps: [{ back: 1, streamedOutput: 4000, durationMs: 1200 }] }, 5000);
		expect(run.state().liveRate).toBeUndefined();
		run.send({ type: "message_start", message }, 6000);
		run.text(6100, 0, 40);
		run.send({ type: "response_usage", steps: [{ back: 1, streamedOutput: 100, durationMs: 2000 }] }, 6200);
		expect(run.state().liveRate).toBeUndefined();
	});
});

describe("Shared throughput rules", () => {
	it.each(["/w/a.jsonl", "acp://opencode/a", "acp://claude/a", "acp://gemini/a", "acp://codex/a"])(
		"samples and settles %s in either column",
		(path) => {
			const reply = { ...message, api: "acp", usage: { ...message.usage, output: 120, reasoning: 20 } };
			const run = samples(reply, path);
			run.text(3900, 0, 35);
			run.text(5900, 0, 245);
			run.check(35);
			run.send({ type: "message_end", message: reply }, 9000);
			run.check(50);
			expect(run.state().sessionRates[path]).toBe(50);
			expect(run.state().rateDetails).toEqual({ tokens: 100, durationMs: 2000 });
		},
	);

	it("keeps the first wait across steering and never charges a tool pause to ACP output", () => {
		const reply = { ...message, api: "acp" };
		const run = samples(reply, "acp://opencode/a");
		run.text(3900, 0, 35);
		run.text(4900, 0, 175);
		run.send({ type: "response_usage" }, 5000);
		run.send({ type: "message_end", message: reply }, 5100);
		run.send({ type: "message_start", message: reply }, 30000);
		run.text(30000, 0, 35);
		run.check(50);
		run.send({ type: "response_usage", steps: [] }, 31000);
		run.send({ type: "message_end", message: reply }, 32000);
		run.check(50);
	});
});
