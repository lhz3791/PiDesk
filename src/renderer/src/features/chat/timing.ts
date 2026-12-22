import type { AgentEvent } from "@shared/protocol/types";

import type { PiStore } from "../../app/store-types";
import {
	assistantChars,
	calibrateCharsPerToken,
	deltaChars,
	estimateTokens,
	responseChars,
	liveRate,
	nextRateSample,
	settledRate,
	settleFirstTokenWait,
	timedOutput,
	timeToFirstToken,
	type StreamingState,
} from "./model";

/**
 * Computes throughput and TTFT store updates for one active-session event.
 *
 * Kept separate from transcript reduction so the wait/rate state machine stays
 * self-contained and folds into the single store write `events.ts` performs.
 */
export function foldTimingEvent(
	event: AgentEvent,
	state: PiStore,
	nextStreaming: StreamingState | null,
	now: number,
): Partial<PiStore> {
	// Each assistant message restarts its own token count, so the previous
	// sample cannot be used as a baseline (it would read as a negative delta).
	// A message whose turn this view never saw (a restored snapshot, an extension's
	// own message) starts the wait here instead; a reading still on screen belongs
	// to the finished turn, so this message begins a new wait.
	if (event.type === "message_start" && event.message.role === "assistant") {
		const freshWait = state.ttft !== undefined || state.rateStartedAt === undefined;
		return {
			rateSample: { tokens: 0, timestamp: now },
			...(freshWait ? { rateStartedAt: now, ttft: undefined } : {}),
			firstTokenAt: undefined,
			lastTokenAt: undefined,
		};
	}

	// Throughput is measured on the streamed characters, not on `usage.output`:
	// Anthropic-style and OpenAI-style providers alike only report the real
	// output-token count in the final event, which would leave the status bar
	// empty for every response. Text, thinking and tool-call arguments all count
	// as generated tokens.
	if (event.type === "message_update") {
		if (!nextStreaming || deltaChars(event.assistantMessageEvent) <= 0) return {};
		const tokens = estimateTokens(responseChars(nextStreaming), state.charsPerToken);
		if (state.firstTokenAt === undefined) {
			// The first generated token ends the wait. It also anchors the rate, so the
			// pause before it is reported as TTFT instead of lowering tok/s.
			if (tokens <= 0) return {};
			const ttft = state.ttft ?? timeToFirstToken(state.rateStartedAt, now);
			return {
				firstTokenAt: now,
				lastTokenAt: now,
				rateSample: { tokens, timestamp: now },
				...(ttft !== undefined ? { ttft } : {}),
			};
		}
		const previous = state.rateSample ?? { tokens: 0, timestamp: state.firstTokenAt };
		const sample = nextRateSample(previous, tokens, now);
		if (sample !== undefined && sample !== previous) {
			const rate = liveRate(previous, sample, state.liveRate);
			// Mirrored for the sidebar row, which reads rates by session path.
			const path = event.sessionPath ?? state.session?.sessionFile;
			return {
				rateSample: sample,
				lastTokenAt: now,
				liveRate: rate ?? state.liveRate,
				...(rate !== undefined && path ? { sessionRates: { ...state.sessionRates, [path]: rate } } : {}),
			};
		}
		// A small delta can fall in the same rounded token estimate.
		return { lastTokenAt: now };
	}

	// Codex can make many requests inside one assistant message. Each report
	// closes its own window, leaving the transcript and initial TTFT intact.
	if (event.type === "response_usage") {
		const chars = (nextStreaming?.responseStartChars ?? 0) - (state.streaming?.responseStartChars ?? 0);
		return {
			...finishSample(state, event.sessionPath, chars, event.streamedOutput),
			firstTokenAt: undefined,
			lastTokenAt: undefined,
			rateSample: undefined,
		};
	}

	if (event.type === "message_end" && event.message.role === "assistant") {
		// The aggregate includes earlier responses and cannot be timed again.
		if (state.streaming?.responseStartChars !== undefined) return {};
		const output = timedOutput(event.message, state.streaming);
		const streamedChars = state.streaming ? responseChars(state.streaming) : 0;
		const chars = streamedChars || assistantChars(event.message);
		const hasOutput = chars > 0 || (event.message.usage?.output ?? 0) > 0;
		return {
			...settleFirstTokenWait(state.rateStartedAt, state.ttft, now, hasOutput, event.message.stopReason),
			...finishSample(state, event.sessionPath, chars, output),
		};
	}

	// Tool execution (such as bash) and turn boundaries must never inherit an
	// unfinished TTFT wait from the model call ahead of them.
	if (
		(event.type === "tool_execution_start" || event.type === "turn_end") &&
		state.ttft === undefined &&
		state.rateStartedAt !== undefined
	) {
		return { rateStartedAt: undefined };
	}

	return {};
}

function finishSample(
	state: PiStore,
	sessionPath: string | undefined,
	chars: number,
	output: number | undefined,
): Partial<PiStore> {
	const rate = settledRate(output, state.firstTokenAt, state.lastTokenAt);
	const charsPerToken = calibrateCharsPerToken(state.charsPerToken, chars, output);
	const path = sessionPath ?? state.session?.sessionFile;
	return {
		...(rate ? { liveRate: rate } : {}),
		...(rate && path ? { sessionRates: { ...state.sessionRates, [path]: rate } } : {}),
		...(charsPerToken !== undefined && charsPerToken !== state.charsPerToken ? { charsPerToken } : {}),
	};
}
