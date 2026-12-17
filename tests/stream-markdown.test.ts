import { describe, expect, it } from "vitest";

import { splitStreamedSegments } from "@renderer/features/chat/model";

/** Where the settled prefix ends and the still-growing tail begins. */
function settled(text: string): number {
	return splitStreamedSegments(text).parts.join("").length;
}

describe("splitStreamedSegments", () => {
	it("settles everything up to the last blank-line boundary", () => {
		const text = "first paragraph\n\nsecond paragraph\n\npartial paragr";
		const segments = splitStreamedSegments(text);
		// The tail always holds the paragraph still being written.
		expect(segments.tail).toBe("partial paragr");
		expect(segments.parts.join("")).toBe(text.slice(0, text.indexOf("partial")));
	});

	it("holds an open fenced code block in the tail", () => {
		const text = "intro\n\n```ts\nconst a = 1;\nconst b = 2;";
		expect(settled(text)).toBe(text.indexOf("```"));
	});

	it("settles a closed code block once a boundary follows it", () => {
		const text = "intro\n\n```ts\nconst a = 1;\n```\n\nnext paragraph";
		expect(settled(text)).toBe(text.indexOf("next"));
	});

	it("keeps blank lines inside a fence out of the boundary", () => {
		const text = "intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```";
		expect(settled(text)).toBe(text.indexOf("```"));
	});

	it("holds list items that continue across blank lines", () => {
		const loose = "intro\n\n- one\n\n- two\n\nafter the list";
		// The blank lines between items continue the list; the one after it settles.
		expect(settled(loose)).toBe(loose.indexOf("after"));
	});

	it("holds indented continuation lines in the tail", () => {
		const text = "intro\n\n    indented code\n    continues\n\nafter";
		expect(settled(text)).toBe(text.indexOf("after"));
	});

	it("never regresses as the text grows", () => {
		const full = "one\n\ntwo\n\n```py\nx = 1\n```\n\nthree\n\n- a\n\n- b\n\ntail";
		let stable = 0;
		for (let end = 1; end < full.length; end += 7) {
			const next = settled(full.slice(0, end));
			expect(next).toBeGreaterThanOrEqual(stable);
			expect(next).toBeLessThanOrEqual(end);
			stable = next;
		}
		// The final paragraph is the tail; everything before it settled.
		expect(settled(full)).toBe(full.indexOf("tail"));
	});

	it("restarts from zero for a new, shorter message", () => {
		expect(settled("one\n\ntwo\n\nthree")).toBeGreaterThan(0);
		expect(settled("short")).toBe(0);
	});

	it("matches a fresh scan across every single-character stream prefix", () => {
		// Exercises multiple consecutive blank lines, a numbered list item starting
		// mid-token (`1` -> `1. item`), and a fence opened directly after a blank run.
		const full = "intro\n\n\npara\n\n1. item one\n\n2. item two\n\n```ts\nconst x = 1;\n\nconst y = 2;\n```\n\ndone";
		for (let end = 1; end <= full.length; end += 1) {
			const prefix = full.slice(0, end);
			const incremental = splitStreamedSegments(prefix);
			// Force a cold scan by resetting the cache with an unrelated string.
			splitStreamedSegments("cold-reset");
			const fresh = splitStreamedSegments(prefix);
			expect(incremental).toEqual(fresh);
		}
	});
});
