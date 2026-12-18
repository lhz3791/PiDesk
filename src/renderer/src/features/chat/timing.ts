import type { AgentEvent } from "@shared/protocol/types";

import type { PiStore } from "../../app/store-types";
import {
	assistantChars,
	calibrateCharsPerToken,
	estimateTokens,
	generatedChars,
	liveRate,
	nextRateSample,
	settledRate,
	settleFirstTokenWait,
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
		if (!nextStreaming) return {};
		const tokens = estimateTokens(generatedChars(nextStreaming), state.charsPerToken);
		if (state.firstTokenAt === undefined) {
			// The first generated token ends the wait. It also anchors the rate, so the
			// pause before it is reported as TTFT instead of lowering tok/s.
			if (tokens <= 0) return {};
			const ttft = timeToFirstToken(state.rateStartedAt, now);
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
		if (tokens > previous.tokens) {
			// A token arrived inside the current sampling window. The settled rate is
			// measured to the last observed token, so the window end moves with it.
			return { lastTokenAt: now };
		}
		return {};
	}

	// The provider's own token count is authoritative once the message ends. It
	// also calibrates the character heuristic for the next live estimate.
	if (event.type === "message_end" && event.message.role === "assistant") {
		const usage = (event.message as { usage?: { output?: number } }).usage;
		// Measured from first to last observed token: a window that no token spanned
		// (one buffered burst, or a provider that never streams) is not a measurement,
		// so it reports nothing rather than dividing by the burst's microseconds.
		const rate = settledRate(usage?.output, state.firstTokenAt, state.lastTokenAt);
		const streamedChars = state.streaming ? generatedChars(state.streaming) : 0;
		// A message can arrive without deltas (a provider that does not stream), so fall
		// back to the settled content instead of losing the calibration sample.
		const chars = streamedChars > 0 ? streamedChars : assistantChars(event.message);
		const charsPerToken = calibrateCharsPerToken(state.charsPerToken, chars, usage?.output);
		const path = event.sessionPath ?? state.session?.sessionFile;
		const hasOutput = chars > 0 || (usage?.output ?? 0) > 0;
		return {
			...settleFirstTokenWait(state.rateStartedAt, state.ttft, now, hasOutput, event.message.stopReason),
			...(rate ? { liveRate: rate } : {}),
			...(rate && path ? { sessionRates: { ...state.sessionRates, [path]: rate } } : {}),
			...(charsPerToken !== undefined && charsPerToken !== state.charsPerToken ? { charsPerToken } : {}),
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
