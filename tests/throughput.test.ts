/**
 * Throughput formatting and the live tokens/s sampler shown in the status bar.
 */
import { describe, expect, it } from "vitest";

import {
	DEFAULT_CHARS_PER_TOKEN,
	calibrateCharsPerToken,
	estimateTokens,
	formatRateValue,
	formatSeconds,
	deltaChars,
	liveRate,
	nextRateSample,
	settledRate,
	settleFirstTokenWait,
	timeToFirstToken,
	rateTone,
} from "../src/renderer/src/features/chat/lib/throughput";

describe("live throughput", () => {
	it("waits for a real measurement window before sampling again", () => {
		const first = nextRateSample(undefined, 10, 1000);
		expect(first).toEqual({ tokens: 10, timestamp: 1000 });
		// Too soon: the previous sample is kept so a burst of deltas cannot divide by ~0.
		expect(nextRateSample(first, 11, 1200)).toBe(first);
		// Under a second of output is a burst, not a rate, so it does not replace the anchor.
		expect(nextRateSample(first, 60, 1600)).toBe(first);
		expect(nextRateSample(first, 40, 2000)).toEqual({ tokens: 40, timestamp: 2000 });
	});

	it("keeps subsecond bursts out of both live smoothing and final rates", () => {
		const start = { tokens: 10, timestamp: 0 };
		const burst = { tokens: 800, timestamp: 999 };
		expect(liveRate(start, burst, undefined)).toBeUndefined();
		expect(liveRate(start, burst, 45)).toBe(45);
		expect(settledRate(790, 0, 999)).toBeUndefined();
		expect(settledRate(790, 0, 1000)).toBe(790);
	});

	it("derives tokens per second from two samples", () => {
		const previous = { tokens: 20, timestamp: 1000 };
		const current = { tokens: 120, timestamp: 3000 };
		expect(liveRate(previous, current, undefined)).toBe(50);
	});

	it("smooths the rate instead of jumping on every sample", () => {
		const previous = { tokens: 20, timestamp: 1000 };
		const current = { tokens: 120, timestamp: 3000 };
		// 0.4 * 100 + 0.6 * 50: the newest window dominates, so it reacts quickly
		expect(liveRate(previous, current, 100)).toBeCloseTo(70, 5);
	});

	it("keeps the last known rate when a window has no new tokens", () => {
		const previous = { tokens: 50, timestamp: 1000 };
		const current = { tokens: 50, timestamp: 3000 };
		expect(liveRate(previous, current, 42)).toBe(42);
		expect(liveRate(undefined, current, 42)).toBeUndefined();
	});

	it("ignores a burst that no token arrival spanned", () => {
		// A buffered stream delivers a whole message in one burst: there is one token
		// arrival, so there is no window to measure and no rate to report.
		expect(settledRate(1240, 3000, 3000)).toBeUndefined();
		expect(settledRate(1240, 3000, undefined)).toBeUndefined();
	});

	it("rounds to whole numbers at or above 10 tok/s", () => {
		expect(formatRateValue(50)).toBe("50 tok/s");
		expect(formatRateValue(522.6)).toBe("523 tok/s");
	});

	it("keeps one decimal below 10 tok/s so small numbers stay meaningful", () => {
		expect(formatRateValue(4.65)).toBe("4.7 tok/s");
	});

	it("returns nothing rather than a misleading zero rate", () => {
		expect(formatRateValue(undefined)).toBeUndefined();
		expect(formatRateValue(0)).toBeUndefined();
		expect(formatRateValue(Number.NaN)).toBeUndefined();
	});
});

describe("estimation and settled correction", () => {
	it("estimates tokens from the streamed character count", () => {
		expect(estimateTokens(0)).toBe(0);
		expect(estimateTokens(7)).toBe(2);
		expect(estimateTokens(350)).toBe(100);
		expect(DEFAULT_CHARS_PER_TOKEN).toBe(3.5);
	});

	it("counts tool-call arguments as generated characters", () => {
		const args = '{"path":"a.txt","content":"hi"}';
		const name = deltaChars({ type: "toolcall_start", contentIndex: 0, id: "t", toolName: "write" });
		const full = deltaChars({ type: "toolcall_delta", contentIndex: 0, delta: args });
		const compact = deltaChars({ type: "toolcall_progress", contentIndex: 0, chars: args.length });
		expect(name + full).toBe("write".length + args.length);
		expect(compact).toBe(full);
	});

	it("learns the provider's real ratio so the estimate stops being a guess", () => {
		// Dense code: 1000 characters for 500 tokens -> 2 chars/token.
		const learned = calibrateCharsPerToken(undefined, 1000, 500);
		expect(learned).toBe(2);
		// The next estimate uses the measured ratio instead of 3.5.
		expect(estimateTokens(1000, learned)).toBe(500);
	});

	it("smooths the learned ratio instead of jumping on one message", () => {
		// 0.4 * 3.5 + 0.6 * 2
		expect(calibrateCharsPerToken(3.5, 1000, 500)).toBeCloseTo(2.6, 5);
	});

	it("ignores unusable samples and clamps absurd ratios", () => {
		expect(calibrateCharsPerToken(3.5, 1000, 0)).toBe(3.5);
		expect(calibrateCharsPerToken(3.5, 0, 500)).toBe(3.5);
		// 100 chars for 1 token is not a believable ratio for text.
		expect(calibrateCharsPerToken(undefined, 100, 1)).toBe(8);
	});

	it("prefers the provider's output count over the estimate once the message settles", () => {
		// Streaming kept no usable usage; the settled message still reports 200 tokens.
		expect(settledRate(200, 1000, 5000)).toBe(50);
	});

	it("falls back to the estimate when a provider reports no usage at all", () => {
		expect(settledRate(0, 1000, 5000)).toBeUndefined();
		expect(settledRate(undefined, 1000, 5000)).toBeUndefined();
		expect(settledRate(200, undefined, 5000)).toBeUndefined();
	});

	it("measures to the last observed token, not to the end of the message", () => {
		// The tail after the last delta is not generation time, and a burst that ends
		// milliseconds after it arrived has no window at all.
		expect(settledRate(200, 1000, 3000)).toBe(100);
		expect(settledRate(1240, 1000, 1030)).toBeUndefined();
	});

	it("drops a generation that lasted less than a second", () => {
		// A fast model that answers in 600 ms is a burst the provider chunked unevenly;
		// publishing 200 tokens over it would read as 333 tok/s.
		expect(settledRate(200, 1000, 1600)).toBeUndefined();
		expect(settledRate(200, 1000, 2000)).toBe(200);
	});
});

describe("throughput colour bands", () => {
	it("bands throughput with fast on the high side", () => {
		expect(rateTone(150)).toBe("good");
		expect(rateTone(100)).toBe("good");
		expect(rateTone(99)).toBe("slow");
		expect(rateTone(50)).toBe("slow");
		expect(rateTone(49)).toBe("alert");
		expect(rateTone(25)).toBe("alert");
		expect(rateTone(24)).toBe("bad");
		expect(rateTone(7)).toBe("bad");
	});

	it("leaves an unmeasured value uncoloured", () => {
		expect(rateTone(undefined)).toBeUndefined();
		expect(rateTone(0)).toBeUndefined();
	});
});

describe("time to first token", () => {
	it("measures the wait before the first generated token", () => {
		expect(timeToFirstToken(1000, 2400)).toBe(1400);
		// Without both ends of the window there is no measurement to report.
		expect(timeToFirstToken(undefined, 2400)).toBeUndefined();
		expect(timeToFirstToken(1000, undefined)).toBeUndefined();
		expect(timeToFirstToken(2000, 1000)).toBeUndefined();
	});

	it("formats sub-ten-second waits with a decimal and longer ones in whole seconds", () => {
		expect(formatSeconds(800)).toBe("0.8 s");
		expect(formatSeconds(12_340)).toBe("12 s");
		expect(formatSeconds(125_000)).toBe("2m 5s");
	});

	it("shows nothing rather than a zero when there is no measurement", () => {
		expect(formatSeconds(undefined)).toBeUndefined();
		expect(formatSeconds(-1)).toBeUndefined();
		expect(formatSeconds(Number.NaN)).toBeUndefined();
	});

	it("settles non-streaming output and clears empty or failed waits", () => {
		expect(settleFirstTokenWait(1000, undefined, 2500, true, "toolUse")).toEqual({ ttft: 1500 });
		expect(settleFirstTokenWait(1000, undefined, 2500, false, "stop")).toEqual({ rateStartedAt: undefined });
		expect(settleFirstTokenWait(1000, undefined, 2500, true, "error")).toEqual({ rateStartedAt: undefined });
		expect(settleFirstTokenWait(1000, undefined, 2500, true, "aborted")).toEqual({ rateStartedAt: undefined });
		// Already settled or never started: leave the existing reading untouched.
		expect(settleFirstTokenWait(1000, 800, 2500, true, "stop")).toEqual({});
		expect(settleFirstTokenWait(undefined, undefined, 2500, true, "stop")).toEqual({});
	});
});
