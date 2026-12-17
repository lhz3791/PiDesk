/**
 * Scrollbar reveal rules.
 *
 * The transcript scrolls itself while output streams, so scroll events are not
 * evidence of a reader: only gestures reveal the thumb. These tests pin the keys
 * that count as scrolling and guard that the renderer installs the reveal rule
 * once, app-wide.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { SCROLLBAR_REVEAL_MS, isScrollGestureKey } from "../src/renderer/src/shared/lib/scroll-reveal";

const noModifiers = { altKey: false, ctrlKey: false, metaKey: false };

describe("isScrollGestureKey", () => {
	it("recognises the keys that scroll a container", () => {
		for (const key of ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]) {
			expect(isScrollGestureKey(key, noModifiers), key).toBe(true);
		}
	});

	it("ignores keys that do not scroll", () => {
		for (const key of ["a", "Enter", "Escape", "Tab"]) {
			expect(isScrollGestureKey(key, noModifiers), key).toBe(false);
		}
	});

	it("treats modified keys as shortcuts, not scrolling", () => {
		expect(isScrollGestureKey("End", { ...noModifiers, ctrlKey: true })).toBe(false);
		expect(isScrollGestureKey("End", { ...noModifiers, metaKey: true })).toBe(false);
		expect(isScrollGestureKey("ArrowDown", { ...noModifiers, altKey: true })).toBe(false);
	});

	it("leaves the thumb up long enough to see where it landed", () => {
		// A reveal that vanished in the same frame would be a flicker, not feedback.
		expect(SCROLLBAR_REVEAL_MS).toBeGreaterThanOrEqual(500);
	});
});

describe("install", () => {
	const main = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/main.tsx", import.meta.url)), "utf8");
	const reveal = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/shared/lib/scroll-reveal.ts", import.meta.url)),
		"utf8",
	);

	it("runs once for the whole window, before the first render", () => {
		expect(main).toContain("installScrollbarReveal()");
	});

	it("reveals from gestures, never from a scroll event alone", () => {
		// The only scroll-driven refresh is gated on a gutter drag; a transcript
		// scrolling itself while output streams must stay invisible.
		const gated = reveal.match(/const onScroll = \(event: Event\) => \{([\s\S]*?)\n\t\};/);
		expect(gated).not.toBeNull();
		expect(gated![1]).toContain("if (dragging && event.target === dragging)");
	});
});
