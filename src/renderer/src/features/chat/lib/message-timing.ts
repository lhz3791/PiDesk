import type { AgentEvent, SessionState } from "@shared/protocol/types";
import { assistantChars, type StreamingState } from "./transcript";
import {
	DEFAULT_CHARS_PER_TOKEN,
	calibrateCharsPerToken,
	deltaChars,
	settleFirstTokenWait,
	settledRate,
	timedOutput,
	timeToFirstToken,
} from "./throughput";
import {
	emptyRateWindow,
	matchingOutput,
	observeRate,
	reconcileResponses,
	type RateDetails,
	type RateWindow,
} from "./rate-window";

export interface MessageTiming {
	rateDetails?: RateDetails;
	rateSample?: RateWindow;
	rateStartedAt?: number;
	firstTokenAt?: number;
	lastTokenAt?: number;
	ttft?: number;
	charsPerToken: number;
}

// Copy missing fields explicitly so a promoted pane clears stale snapshot data.
export function timingFields(state?: MessageTiming): MessageTiming {
	return {
		rateDetails: state?.rateDetails,
		rateSample: state?.rateSample,
		rateStartedAt: state?.rateStartedAt,
		firstTokenAt: state?.firstTokenAt,
		lastTokenAt: state?.lastTokenAt,
		ttft: state?.ttft,
		charsPerToken: state?.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN,
	};
}

type TimingPatch = Partial<MessageTiming> & { rate?: number };

/** Apply the same sampling, calibration and TTFT rules in either column. */
export function foldMessageTiming(
	event: AgentEvent,
	state: MessageTiming & { streaming: StreamingState | null },
	nextStreaming: StreamingState | null,
	now: number,
	lastRate: number | undefined,
): TimingPatch {
	// Each assistant message restarts its own token count, so the previous
	// sample cannot be used as a baseline (it would read as a negative delta).
	// A message whose turn this view never saw (a restored snapshot, an extension's
	// own message) starts the wait here instead; a reading still on screen belongs
	// to the finished turn, so this message begins a new wait.
	if (event.type === "message_start" && event.message.role === "assistant") {
		// ACP can split an assistant message to echo steering within one turn.
		const freshWait = state.rateStartedAt === undefined || (state.ttft !== undefined && event.message.api !== "acp");
		return {
			rateSample: emptyRateWindow(now, state.rateSample),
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
		const delta = deltaChars(event.assistantMessageEvent);
		if (!nextStreaming || delta <= 0) return {};
		const { sample, rate } = observeRate(
			state.rateSample,
			delta,
			now,
			lastRate,
			state.charsPerToken,
			event.assistantMessageEvent.type === "toolcall_start",
		);

		const ttft = state.ttft ?? timeToFirstToken(state.rateStartedAt, now);
		return {
			firstTokenAt: state.firstTokenAt ?? now,
			lastTokenAt: now,
			rateSample: sample,
			...(ttft !== undefined ? { ttft } : {}),
			...(rate !== undefined ? { rate, rateDetails: undefined } : {}),
		};
	}

	if (event.type === "session_stats" && event.stats.lastResponse) {
		const sample = state.rateSample;
		// A delayed native reading belongs to a closed step. Leave a newer live
		// measurement and its timing anchors intact.
		if (!sample?.closed?.length || sample.lastReadingAt !== undefined) return {};
		const details = event.stats.lastResponse;
		const rate = settledRate(details.tokens, 0, details.durationMs);
		if (rate === undefined) return {};
		return {
			rate,
			rateDetails: details,
			rateSample: { ...sample, showPrevious: true },
		};
	}

	if (event.type === "response_usage") {
		const result = reconcileResponses(
			event,
			state.rateSample,
			state.firstTokenAt,
			state.lastTokenAt,
			now,
			state.charsPerToken,
		);

		return {
			...(result.rate ? { rate: result.rate, rateDetails: result.details } : {}),
			...(result.ratio !== undefined ? { charsPerToken: result.ratio } : {}),
			firstTokenAt: undefined,
			lastTokenAt: undefined,
			rateSample: result.next,
		};
	}

	if (event.type === "message_end" && event.message.role === "assistant") {
		// The aggregate includes earlier responses and cannot be timed again.
		if (state.streaming?.hasResponseUsage) return {};
		const output = timedOutput(event.message, state.streaming);
		const chars = state.rateSample?.chars || assistantChars(event.message);
		const hasOutput = chars > 0 || (event.message.usage?.output ?? 0) > 0;
		return {
			...settleFirstTokenWait(state.rateStartedAt, state.ttft, now, hasOutput, event.message.stopReason),
			...finishSample(state, chars, output, now),
		};
	}

	if (event.type === "tool_execution_start" || event.type === "turn_end") {
		// Some providers deliver a complete tool call without argument deltas.
		const patch: TimingPatch = {};
		if (event.type === "tool_execution_start" && !state.rateSample?.showPrevious) {
			patch.rateSample = { ...(state.rateSample ?? emptyRateWindow(now)), showPrevious: true };
		}
		if (state.ttft === undefined && state.rateStartedAt !== undefined) patch.rateStartedAt = undefined;
		return patch;
	}

	return {};
}

function finishSample(state: MessageTiming, chars: number, output: number | undefined, now: number): TimingPatch {
	const { rate, details } = reconcileResponses(
		{ type: "response_usage", streamedOutput: output },
		state.rateSample,
		state.firstTokenAt,
		state.lastTokenAt,
		now,
	);
	// Pi can also deliver complete non-streaming messages suitable for calibration.
	const charsPerToken = calibrateCharsPerToken(state.charsPerToken, chars, matchingOutput(output, chars));
	return {
		...(rate ? { rate, rateDetails: details } : {}),
		...(charsPerToken !== undefined && charsPerToken !== state.charsPerToken ? { charsPerToken } : {}),
	};
}

interface ProgressState {
	session: SessionState | null;
	runStartedAt?: number;
	runSettledAt?: number;
	ttft?: number;
	rateStartedAt?: number;
}

/** Time neither compaction nor retry backoff as a wait for provider output. */
export function progressPatch(state: ProgressState, event: AgentEvent, now: number): Partial<ProgressState> {
	const patch: Partial<ProgressState> = {};
	if (event.type === "compaction_start" || event.type === "compaction_end") {
		if (state.session) patch.session = { ...state.session, isCompacting: event.type === "compaction_start" };
	}
	if (state.ttft !== undefined) return patch;
	if (event.type === "auto_retry_start" || event.type === "compaction_start") {
		if (state.rateStartedAt !== undefined) patch.rateStartedAt = undefined;
	} else if (event.type === "compaction_end") {
		const inRun = state.session?.isStreaming || (state.runStartedAt !== undefined && state.runSettledAt === undefined);
		if (
			inRun &&
			event.reason === "threshold" &&
			!event.aborted &&
			!event.errorMessage &&
			state.rateStartedAt === undefined
		)
			patch.rateStartedAt = now;
	}
	return patch;
}
