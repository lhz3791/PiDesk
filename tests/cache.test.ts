import { describe, expect, it } from "vitest";

import { promptCacheShare } from "../src/shared/domain/usage";
import { formatCacheRate } from "../src/renderer/src/features/usage/lib/format";

describe("cache hit rate", () => {
	it("counts every billed prompt token, matching pi's own cost split", () => {
		// A turn that caches its whole prompt paid for the write; counting only fresh
		// input would call that a 0% hit and reading only the read would call it 100%.
		expect(promptCacheShare({ input: 100, cacheRead: 800, cacheWrite: 100 })).toBe(0.8);
		expect(promptCacheShare({ input: 0, cacheRead: 1000, cacheWrite: 0 })).toBe(1);
	});

	it("stays hidden until a provider has actually served a cache read", () => {
		// No caching at all, the first turn that only writes the cache, and a fresh
		// session: none of these have a hit rate, and none should read as a fault.
		expect(promptCacheShare({ input: 1200, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
		expect(promptCacheShare({ input: 100, cacheRead: 0, cacheWrite: 900 })).toBeUndefined();
		expect(promptCacheShare({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
	});

	it("clamps an inconsistent provider split instead of printing over 100%", () => {
		expect(promptCacheShare({ input: -100, cacheRead: 500, cacheWrite: 100 })).toBe(1);
	});
});

describe("formatting a hit rate", () => {
	it("keeps one decimal for the dedicated hit rate", () => {
		expect(formatCacheRate(0.083)).toBe("8.3%");
		expect(formatCacheRate(0.7812)).toBe("78.1%");
		expect(formatCacheRate(1)).toBe("100.0%");
	});

	it("shows nothing rather than zero when there is no measurement", () => {
		expect(formatCacheRate(undefined)).toBeUndefined();
		expect(formatCacheRate(0)).toBeUndefined();
		expect(formatCacheRate(Number.NaN)).toBeUndefined();
		// A tiny but real cache read still counts.
		expect(formatCacheRate(0.0004)).toBe("<0.1%");
		expect(formatCacheRate(0.001)).toBe("0.1%");
	});
});
