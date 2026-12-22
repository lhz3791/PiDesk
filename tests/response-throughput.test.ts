import { describe, expect, it } from "vitest";
import type { AgentEvent, AssistantMessage } from "@shared/protocol/types";
import { usePiStore } from "../src/renderer/src/app/store";
import { reduceEvent } from "../src/renderer/src/features/chat/model";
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

function samples(start = message) {
	let state = { ...usePiStore.getInitialState(), rateStartedAt: 1000 };
	let pane = viewFromTranscript([], "zh");
	function send(event: AgentEvent, now: number) {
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

	it("preserves the OpenCode estimate when only the combined prompt count is available", () => {
		const run = samples();
		run.text(3900, 0, 35);
		run.text(5900, 0, 350);
		run.send({ type: "response_usage" }, 5900);
		run.check(50);
		run.text(35900, 2, 35);
		run.check(50);
		run.text(37900, 2, 350);
		run.send({ type: "message_end", message: { ...message, api: "acp" } }, 40000);
		run.check(50);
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
