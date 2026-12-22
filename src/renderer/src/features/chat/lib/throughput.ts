/**
 * Throughput reporting for the status bar.
 *
 * pi's usage payload has no timing, and — at least for Anthropic-compatible
 * gateways — no output-token count until the very end of the stream: every
 * `content_block_delta` carries no usage, `message_start` reports
 * `output_tokens: 0`, and only the final `message_delta` carries the real total.
 * OpenAI-compatible providers behave the same way (usage in the last chunk).
 *
 * So a live rate cannot be computed from `usage.output`. It is measured on the
 * streamed characters instead, using pi's own 3.5 characters-per-token heuristic
 * (packages/pi-ai/dist/utils/estimate.js), which is corrected per message with the
 * provider's authoritative count once the message settles. The correction also
 * calibrates the heuristic, because code and JSON cost more tokens per character
 * than prose.
 *
 * The character count has to match what the provider bills as output: text,
 * thinking and tool calls alike (see `generatedChars`). pi turns are tool-heavy, so
 * dropping the argument JSON made those tokens invisible.
 *
 * The wait for the first token is kept out of the rate: it is measured on its own
 * (`timeToFirstToken`) and shown beside the rate, because a 30 s pause followed by
 * 10 s of streaming must not read as 12.5 tok/s when generation ran at 50. The same
 * rule keeps a burst out of the rate: a window that no token arrival spanned is not a
 * measurement, so it yields no number at all rather than a division by microseconds.
 *
 * A rate also needs a full second of output behind it. A shorter window is dominated
 * by how the provider chunks its stream — one delayed delta followed by a flush can
 * read as hundreds of tok/s — so sub-second bursts are dropped rather than published
 * as a number the user would compare across models.
 *
 * Every sampler state below belongs to one session. Several pi processes may stream
 * at once, and each is measured against its own token arrivals, so a background run
 * never adds to the rate on screen; the store keeps the state per session and feeds
 * it the moment each event arrived (see `handleEvent`'s `observedAt`).
 *
 * These helpers are pure so the measurement rules can be tested without a browser.
 */
import type { AssistantMessage, AssistantStreamEvent } from "@shared/protocol/types";
import type { StreamingState } from "./transcript";

/** pi's own estimator (packages/pi-ai/dist/utils/estimate.js). */
export const DEFAULT_CHARS_PER_TOKEN = 3.5;

/** Guards against a pathological ratio being folded into the calibration. */
const MIN_CHARS_PER_TOKEN = 1.5;
const MAX_CHARS_PER_TOKEN = 8;

/** One sample of a running generation. `tokens` may come from usage or an estimate. */
export interface RateSample {
	tokens: number;
	timestamp: number;
}

/**
 * The shortest window a rate may be measured over. Chunked streams deliver tokens in
 * uneven bursts, so anything shorter than a second reports the burst pattern instead
 * of the generation speed; it also means a rate only appears once output has been
 * running for a second, not on the first delta.
 */
const MIN_WINDOW_MS = 1000;

export function estimateTokens(chars: number, charsPerToken = DEFAULT_CHARS_PER_TOKEN): number {
	if (!Number.isFinite(chars) || chars <= 0) return 0;
	const ratio = charsPerToken > 0 ? charsPerToken : DEFAULT_CHARS_PER_TOKEN;
	return Math.ceil(chars / ratio);
}

/**
 * Characters a streaming assistant message has generated so far: text, thinking,
 * and each tool call's name plus the length of its streamed arguments.
 *
 * Tool arguments count. pi's own estimator (`estimateMessageTokens`) adds them, and
 * every provider bills the JSON a model emits for a call as output tokens, so a
 * message that is only a tool call still generated tokens. Measuring text only made
 * those windows look empty (a write call with a large file body showed no rate at
 * all) and biased the calibrated ratio downwards whenever a message mixed prose and
 * a large call.
 */
export function generatedChars(
	streaming: Pick<StreamingState, "text" | "thinking" | "toolCalls" | "streamedThinking">,
): number {
	// An end-only summary must not train the character estimator either.
	let chars = streaming.text.length + (streaming.streamedThinking === false ? 0 : streaming.thinking.length);
	for (const call of Object.values(streaming.toolCalls)) {
		chars += call.name.length + call.argsChars;
	}
	return chars;
}

/** End events repeat a whole block, sometimes long after its final delta. */
export function deltaChars(update: AssistantStreamEvent): number {
	if ("delta" in update) return update.delta.length;
	if (update.type === "toolcall_progress") return update.chars;
	if (update.type === "toolcall_start") return update.toolName?.length ?? 0;
	return 0;
}

/** pi includes reasoning in output even when it streamed only the answer.
 * Keep the full count on the message and time just the observed output. */
export function timedOutput(message: AssistantMessage, stream: StreamingState | null): number | undefined {
	const output = message.usage?.output;
	const reasoning = message.usage?.reasoning;
	if (!output || !reasoning || reasoning <= 0 || reasoning > output) return output;
	const visible = stream
		? stream.streamedThinking
		: message.content.some((block) => block.type === "thinking" && !block.redacted && block.thinking.trim());
	return visible ? output : output - reasoning;
}

/** A single transcript item may span several independent model responses. */
export function responseChars(streaming: StreamingState): number {
	return generatedChars(streaming) - (streaming.responseStartChars ?? 0);
}

/**
 * Learns this provider's real characters-per-token ratio from a settled message.
 *
 * Anthropic-style providers report the final output-token count, which is exactly
 * what the live estimate guessed at. Folding that back in makes the next
 * estimate accurate for this model and content type (code, JSON and CJK all
 * differ from English prose). The ratio is smoothed and clamped so one odd
 * message cannot distort it.
 */
export function calibrateCharsPerToken(
	previous: number | undefined,
	chars: number,
	outputTokens: number | undefined,
): number | undefined {
	if (!outputTokens || !Number.isFinite(outputTokens) || outputTokens <= 0) return previous;
	if (!Number.isFinite(chars) || chars <= 0) return previous;
	const observed = chars / outputTokens;
	if (!Number.isFinite(observed)) return previous;
	const clamped = Math.min(MAX_CHARS_PER_TOKEN, Math.max(MIN_CHARS_PER_TOKEN, observed));
	if (previous === undefined) return clamped;
	// The newest message dominates, so a switch in output style is picked up fast.
	return previous * 0.4 + clamped * 0.6;
}

/**
 * Keeps the latest sample only when a measurable window has elapsed.
 *
 * Returns the previous sample unchanged while the window is too short, so the
 * caller can skip work. Token counts that go backwards (a new message reusing the
 * same sampler) restart the measurement instead of producing a negative delta.
 */
export function nextRateSample(
	previous: RateSample | undefined,
	tokens: number,
	timestamp: number,
): RateSample | undefined {
	if (!Number.isFinite(tokens) || tokens <= 0) return previous;
	if (!previous) return { tokens, timestamp };
	if (tokens < previous.tokens) return { tokens, timestamp };
	if (timestamp - previous.timestamp < MIN_WINDOW_MS) return previous;
	return { tokens, timestamp };
}

/**
 * Tokens per second between two samples.
 *
 * The newest window dominates the exponential average (0.6) so the number reacts
 * quickly while still smoothing the jitter of a chunked stream. Returns the last
 * known rate while a window has no new tokens yet.
 */
export function liveRate(
	previous: RateSample | undefined,
	current: RateSample | undefined,
	lastRate: number | undefined,
): number | undefined {
	if (!previous || !current) return undefined;
	const elapsed = (current.timestamp - previous.timestamp) / 1000;
	if (!Number.isFinite(elapsed) || elapsed <= 0) return lastRate;
	const rate = (current.tokens - previous.tokens) / elapsed;
	if (!Number.isFinite(rate) || rate <= 0) return lastRate;
	return lastRate ? lastRate * 0.4 + rate * 0.6 : rate;
}

/**
 * Authoritative rate for a finished message: the provider's own output-token
 * count over the window in which tokens were actually seen arriving, so the wait
 * for the first token is reported separately as TTFT instead of lowering the rate.
 * Used instead of the estimate once the message settles, and kept until the next
 * message starts.
 *
 * The window ends at the last observed token, not at `message_end`: a gateway that
 * buffers its stream delivers the whole message in one burst and ends it
 * milliseconds later, which divided a full message's count by 30 ms and produced
 * 41 333 tok/s. Two observations are the minimum for a measurement, so a burst that
 * was never spanned by token arrivals has no rate and the live estimate stands. The
 * 1 s floor applies here too: a message generated in under a second is a burst, not
 * a throughput measurement.
 */
export function settledRate(
	outputTokens: number | undefined,
	firstTokenAt: number | undefined,
	lastTokenAt: number | undefined,
): number | undefined {
	if (!outputTokens || firstTokenAt === undefined || lastTokenAt === undefined) return undefined;
	const elapsed = lastTokenAt - firstTokenAt;
	if (!Number.isFinite(elapsed) || elapsed < MIN_WINDOW_MS) return undefined;
	const rate = outputTokens / (elapsed / 1000);
	return Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

/**
 * Time from the request going out to its first generated token, in milliseconds.
 *
 * pi emits `message_start` for the assistant message only once the provider has
 * responded, which is a millisecond before its first delta — timing from there
 * measured nothing. The baseline is the `turn_start` that sent the request, so
 * this is the wait on the model (queueing and time to first byte), not the whole
 * request and not the turn's tool calls.
 */
export function timeToFirstToken(startedAt: number | undefined, firstTokenAt: number | undefined): number | undefined {
	if (startedAt === undefined || firstTokenAt === undefined) return undefined;
	const elapsed = firstTokenAt - startedAt;
	return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined;
}

/**
 * Closes an unfinished TTFT wait when an assistant message settles without deltas.
 *
 * Non-streaming responses carry their output only in `message_end`, so settling
 * TTFT there freezes the reading before any tool call runs; empty, errored or
 * aborted messages clear the wait instead so bash runs and retry backoffs are
 * never counted as waiting for a first token.
 */
export function settleFirstTokenWait(
	startedAt: number | undefined,
	ttft: number | undefined,
	now: number,
	hasOutput: boolean,
	stopReason: string | undefined,
): { ttft?: number; rateStartedAt?: undefined } {
	if (ttft !== undefined || startedAt === undefined) return {};
	const settled =
		hasOutput && stopReason !== "error" && stopReason !== "aborted" ? timeToFirstToken(startedAt, now) : undefined;
	return settled !== undefined ? { ttft: settled } : { rateStartedAt: undefined };
}

/**
 * Formats a measured duration for the status bar: `0.8s`, `5.3s`, `12s`, `2m 5s`.
 * Below ten seconds the decimal separates "connecting" from "slow"; past that the
 * extra digit is noise. Returns nothing for a missing or negative measurement
 * rather than a placeholder that reads like a real number.
 */
export function formatSeconds(duration: number | undefined): string | undefined {
	if (duration === undefined || !Number.isFinite(duration) || duration < 0) return undefined;
	const seconds = duration / 1000;
	if (seconds < 10) return `${seconds.toFixed(1)}s`;
	if (seconds < 60) return `${Math.round(seconds)}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * How long a run has been (or was) going, in milliseconds.
 *
 * The run in flight has no end yet, so the caller passes the current time; a
 * settled run ends at its own mark, which keeps the reading stopped where the
 * work stopped instead of growing while the user reads the answer. A missing
 * start (a run that began before this view listened) has no measurement at all.
 */
export function runElapsedMs(
	startedAt: number | undefined,
	settledAt: number | undefined,
	now: number,
): number | undefined {
	if (startedAt === undefined) return undefined;
	const elapsed = (settledAt ?? now) - startedAt;
	return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined;
}

/**
 * Formats a run's clock as `0:07`, `1:23`, `12:05`, `1:02:03`.
 *
 * A task length is read against other task lengths, so it keeps a fixed
 * `m:ss` shape with a padded seconds field: a number that changes width every
 * second would drag the readings beside it back and forth while the run streams.
 */
export function formatRunClock(duration: number | undefined): string | undefined {
	if (duration === undefined || !Number.isFinite(duration) || duration < 0) return undefined;
	const totalSeconds = Math.floor(duration / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = String(totalSeconds % 60).padStart(2, "0");
	if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`;
	return `${minutes}:${seconds}`;
}

/**
 * Quality of an output-rate measurement, used to colour the live indicators:
 * `good` is fast, `slow` is ordinary, `alert` is worth noticing and `bad` is
 * dripping.
 */
export type MetricTone = "good" | "slow" | "alert" | "bad";

/**
 * Bands for output throughput: 100 tok/s and up feels immediate even for a long
 * answer, 50 is ordinary for a large hosted model, 25 and below is dripping. The
 * thresholds are deliberately coarse: the colour answers "is this worth waiting
 * for?", not "which model is faster".
 */
export function rateTone(rate: number | undefined): MetricTone | undefined {
	if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return undefined;
	if (rate >= 100) return "good";
	if (rate >= 50) return "slow";
	if (rate >= 25) return "alert";
	return "bad";
}

/**
 * Formats a throughput value. One decimal below 10 keeps small numbers
 * meaningful; whole numbers above. Returns nothing rather than a misleading
 * `0 tok/s` when there is no measurement yet.
 */
export function formatRateValue(rate: number | undefined): string | undefined {
	if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return undefined;
	return `${rate < 10 ? rate.toFixed(1) : Math.round(rate)} tok/s`;
}

/**
 * Placeholders for the status bar before a measurement exists. The bar shows the
 * timings permanently — a greeting turn must not resize it — so the zeros carry the
 * same units as the real readings and are not coloured by the quality bands.
 */
export const ZERO_TTFT = "0.0s";
export const ZERO_RATE = "0 tok/s";
