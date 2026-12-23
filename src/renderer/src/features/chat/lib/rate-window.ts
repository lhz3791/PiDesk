import type { ResponseUsageEvent } from "@shared/protocol/types";
import {
	calibrateCharsPerToken,
	estimateTokens,
	liveRate,
	nextRateSample,
	settledRate,
	type RateSample,
} from "./throughput";

/** The anchor is the previous one-second sample. Track arrivals separately
 * so that replacing a block at text_end cannot add to the next sample. */
export interface RateWindow extends RateSample {
	chars: number;
	anchorChars: number;
	batchAt: number;
	batchChars: number;
	windowPeak: number;
	responsePeak: number;
	hasTool?: boolean;
	/** Most recently closed OpenCode windows, newest first. */
	closed?: RateSpan[];
}

export function emptyRateWindow(now: number): RateWindow {
	return {
		timestamp: now,
		tokens: 0,
		chars: 0,
		anchorChars: 0,
		batchAt: now,
		batchChars: 0,
		windowPeak: 0,
		responsePeak: 0,
	};
}

// Native events are coalesced for up to 96 ms. Require unusually fast
// readings to be sustained across batches, even for the final correction.
const FAST_RATE = 1000;

function buffered(rate: number, peak: number, chars: number): boolean {
	return rate >= FAST_RATE && peak * 3 >= chars;
}

export function observeRate(
	previous: RateWindow | undefined,
	delta: number,
	now: number,
	lastRate: number | undefined,
	charsPerToken?: number,
	toolStart = false,
): { sample: RateWindow; rate?: number } {
	const prev = previous ?? emptyRateWindow(now);
	const chars = prev.chars + delta;
	const tokens = estimateTokens(chars, charsPerToken);
	const sameBatch = prev.chars > 0 && now - prev.batchAt < 100;
	const batchChars = sameBatch ? prev.batchChars + delta : delta;
	// A batch can straddle the anchor. Only its new characters belong to
	// this window, while the whole batch still counts for final settlement.
	const windowPeak = Math.max(prev.windowPeak, Math.min(batchChars, chars - prev.anchorChars));
	const sample = {
		...prev,
		hasTool: prev.hasTool || toolStart,
		chars,
		batchAt: sameBatch ? prev.batchAt : now,
		batchChars,
		windowPeak,
		responsePeak: Math.max(prev.responsePeak, batchChars),
	};
	const anchor = prev.chars ? nextRateSample(prev, tokens, now) : { tokens, timestamp: now };
	if (!anchor || anchor === prev) return { sample };

	// Advance past a buffered interval so the next normal window can recover.
	sample.tokens = tokens;
	sample.timestamp = now;
	sample.anchorChars = chars;
	sample.windowPeak = prev.chars ? 0 : batchChars;
	if (!prev.chars) return { sample };
	const raw = liveRate(prev, sample, undefined);
	// A huge first batch followed by a tiny tail cannot be timed from either end.
	if (windowPeak > 3 * (chars - prev.anchorChars)) return { sample };
	if (!raw || buffered(raw, windowPeak, chars - prev.anchorChars)) return { sample };
	return { sample, rate: liveRate(prev, sample, lastRate) };
}

/** A combined usage report or unseen reasoning can dwarf the streamed text.
 * Allow even byte-level tokenization and a little tool framing overhead. */
export function matchingOutput(output: number | undefined, chars: number): number | undefined {
	return output && output > 4 * chars + 64 ? undefined : output;
}

export function finishRate(
	sample: RateWindow | undefined,
	output: number | undefined,
	first: number | undefined,
	last: number | undefined,
): number | undefined {
	if (!sample?.chars) return undefined;
	const rate = settledRate(matchingOutput(output, sample.chars), first, last);
	return rate && !buffered(rate, sample.responsePeak, sample.chars) ? rate : undefined;
}

interface RateSpan {
	chars: number;
	peak: number;
	hasTool?: boolean;
	elapsed?: number;
}

export interface RateDetails {
	tokens: number;
	durationMs: number;
	native: boolean;
	calls: number;
}

/** Match each reported count to its own arrivals, even when the last
 * call was just a short acknowledgement after a long tool step. */
export function reconcileResponses(
	event: ResponseUsageEvent,
	sample: RateWindow | undefined,
	first: number | undefined,
	last: number | undefined,
	now: number,
	charsPerToken?: number,
) {
	const current: RateSpan = {
		chars: sample?.chars ?? 0,
		peak: sample?.responsePeak ?? 0,
		hasTool: sample?.hasTool,
		elapsed: first !== undefined && last !== undefined ? last - first : undefined,
	};
	const spans = [current, ...(sample?.closed ?? [])];
	if (!event.steps && event.streamedOutput === undefined) {
		// OpenCode reports individual counts after the prompt. Keep only
		// numeric spans, bounded like the native query in acp_project/usage.rs.
		return { next: { ...emptyRateWindow(now), closed: spans.slice(0, 64) } };
	}

	let details: RateDetails | undefined;
	let rate: number | undefined;
	let ratio = charsPerToken;
	// Apply the moving average oldest first so the latest call carries the most weight.
	const steps = event.steps ?? [{ back: 0, streamedOutput: event.streamedOutput, durationMs: undefined }];
	for (let i = steps.length - 1; i >= 0; i--) {
		const step = steps[i]!;
		const span = spans[step.back];
		if (!span?.chars) continue;
		const durationMs = step.durationMs ?? span.elapsed;
		const tokens = step.streamedOutput;
		if (!tokens || durationMs === undefined) continue;
		// A tool may arrive as just a name over ACP. Trust a matched native
		// count and clock, but never train on missing argument characters.
		const matched = matchingOutput(tokens, span.chars);
		const speed = settledRate(tokens, 0, durationMs);
		if (!speed || buffered(speed, span.peak, span.chars)) continue;
		if (!matched && (!span.hasTool || step.durationMs === undefined || speed >= FAST_RATE)) continue;
		rate = speed;
		details = { tokens, durationMs, native: step.durationMs !== undefined, calls: (details?.calls ?? 0) + 1 };
		if (ratio !== undefined && matched && span.chars >= tokens) {
			ratio = calibrateCharsPerToken(ratio, span.chars, tokens);
		}
	}
	return { rate, details, ratio, next: undefined };
}
