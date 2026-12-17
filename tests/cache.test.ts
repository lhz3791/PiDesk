import { describe, expect, it } from "vitest";

import { cacheHitRate, formatCacheRate } from "../src/renderer/src/features/status/lib/cache";

describe("cache hit rate", () => {
	it("counts every billed prompt token, matching pi's own cost split", () => {
		// A turn that caches its whole prompt paid for the write; counting only fresh
		// input would call that a 0% hit and reading only the read would call it 100%.
		expect(cacheHitRate({ input: 100, cacheRead: 800, cacheWrite: 100 })).toBe(0.8);
		expect(cacheHitRate({ input: 0, cacheRead: 1000, cacheWrite: 0 })).toBe(1);
	});

	it("stays hidden until a provider has actually served a cache read", () => {
		// No caching at all, the first turn that only writes the cache, and a fresh
		// session: none of these have a hit rate, and none should read as a fault.
		expect(cacheHitRate({ input: 1200, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
		expect(cacheHitRate({ input: 100, cacheRead: 0, cacheWrite: 900 })).toBeUndefined();
		expect(cacheHitRate({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
		expect(cacheHitRate(undefined)).toBeUndefined();
	});

	it("clamps an inconsistent provider split instead of printing over 100%", () => {
		expect(cacheHitRate({ input: -100, cacheRead: 500, cacheWrite: 100 })).toBe(1);
	});
});

describe("formatting a hit rate", () => {
	it("keeps one decimal below ten percent and rounds above it", () => {
		expect(formatCacheRate(0.083)).toBe("8.3%");
		expect(formatCacheRate(0.7812)).toBe("78%");
		expect(formatCacheRate(1)).toBe("100%");
	});

	it("shows nothing rather than zero when there is no measurement", () => {
		expect(formatCacheRate(undefined)).toBeUndefined();
		expect(formatCacheRate(0)).toBeUndefined();
		expect(formatCacheRate(Number.NaN)).toBeUndefined();
		// A share that would print as `0.0%` reads as a fault; it is hidden instead.
		expect(formatCacheRate(0.0004)).toBeUndefined();
		expect(formatCacheRate(0.0006)).toBe("0.1%");
	});
});
