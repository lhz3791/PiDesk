/**
 * Transcript scroll-following rules.
 *
 * While pi streams, the transcript re-pins itself to the bottom every frame. The
 * old rule was pure distance-based, so a small manual scroll was immediately
 * undone before it passed the threshold and the view felt force-scrolled. These
 * tests pin down the gesture-based pause and the "only at the bottom" resume.
 */
import { describe, expect, it } from "vitest";

import {
	BOTTOM_SLACK_PX,
	SCROLLBAR_HIT_PX,
	distanceFromBottom,
	followsAfterGestureStart,
	followsAfterScroll,
	followsAfterWheel,
	hasOverflow,
	isAtBottom,
	isScrollbarPress,
} from "../src/renderer/src/shared/lib/stick-to-bottom";

/** A 1000px-tall list in a 400px viewport. */
function metrics(scrollTop: number, overrides: Partial<{ scrollHeight: number; clientHeight: number }> = {}) {
	return { scrollHeight: 1000, clientHeight: 400, scrollTop, ...overrides };
}

describe("distanceFromBottom", () => {
	it("measures the remaining scroll distance", () => {
		expect(distanceFromBottom(metrics(600))).toBe(0);
		expect(distanceFromBottom(metrics(500))).toBe(100);
	});

	it("clamps rubber-band overscroll to zero", () => {
		expect(distanceFromBottom(metrics(700))).toBe(0);
	});
});

describe("followsAfterScroll", () => {
	it("resumes only at the bottom", () => {
		expect(followsAfterScroll(metrics(600))).toBe(true);
		expect(followsAfterScroll(metrics(600 - BOTTOM_SLACK_PX))).toBe(true);
		expect(followsAfterScroll(metrics(600 - BOTTOM_SLACK_PX - 1))).toBe(false);
	});

	it("does not resume a little above the bottom", () => {
		expect(followsAfterScroll(metrics(520))).toBe(false);
	});
});

describe("followsAfterWheel", () => {
	it("pauses on any upward wheel, even at the bottom", () => {
		expect(followsAfterWheel(true, -1, metrics(600))).toBe(false);
		expect(followsAfterWheel(true, -120, metrics(0))).toBe(false);
	});

	it("keeps following on a downward wheel only at the bottom", () => {
		expect(followsAfterWheel(false, 120, metrics(600))).toBe(true);
		expect(followsAfterWheel(false, 120, metrics(500))).toBe(false);
	});

	it("keeps an already paused view paused", () => {
		expect(followsAfterWheel(false, 0, metrics(300))).toBe(false);
	});
});

describe("followsAfterGestureStart", () => {
	it("pauses following when a drag starts away from the bottom", () => {
		expect(followsAfterGestureStart(true, metrics(300))).toBe(false);
	});

	it("leaves the state alone when it starts at the bottom", () => {
		expect(followsAfterGestureStart(true, metrics(600))).toBe(true);
		expect(followsAfterGestureStart(false, metrics(600))).toBe(false);
	});
});

describe("isAtBottom as the scroll rule", () => {
	it("never pauses following, even away from the bottom", () => {
		// Scroll anchoring and re-rendered streaming blocks produce these events.
		expect(isAtBottom(true, metrics(200))).toBe(true);
	});

	it("resumes following once the position is back at the bottom", () => {
		expect(isAtBottom(false, metrics(600))).toBe(true);
		expect(isAtBottom(false, metrics(400))).toBe(false);
	});
});

describe("isScrollbarPress", () => {
	const right = 900;

	it("matches presses on the right-hand gutter", () => {
		expect(isScrollbarPress(right - 4, right)).toBe(true);
		expect(isScrollbarPress(right - SCROLLBAR_HIT_PX, right)).toBe(true);
	});

	it("ignores presses in the content area", () => {
		expect(isScrollbarPress(right - SCROLLBAR_HIT_PX - 1, right)).toBe(false);
		expect(isScrollbarPress(right - 400, right)).toBe(false);
	});

	it("ignores presses outside the element", () => {
		expect(isScrollbarPress(right + 20, right)).toBe(false);
	});
});

describe("hasOverflow", () => {
	it("detects a transcript that fits its viewport", () => {
		expect(hasOverflow({ scrollHeight: 400, clientHeight: 400, scrollTop: 0 })).toBe(false);
		expect(hasOverflow(metrics(0))).toBe(true);
	});
});

describe("isAtBottom", () => {
	it("is true while following, even before the auto-scroll lands", () => {
		// The jump-to-latest button must not flash on while output is streaming.
		expect(isAtBottom(true, metrics(300))).toBe(true);
	});

	it("is true at the bottom even after following was paused", () => {
		expect(isAtBottom(false, metrics(600))).toBe(true);
	});

	it("is false while older output is on screen", () => {
		expect(isAtBottom(false, metrics(200))).toBe(false);
		expect(isAtBottom(false, metrics(600 - BOTTOM_SLACK_PX - 1))).toBe(false);
	});
});
