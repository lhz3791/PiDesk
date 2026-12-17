/**
 * Custom scrollbar geometry.
 *
 * The transcript's viewport ends above the composer, so its native scrollbar
 * would stop there too and the reader could never drag to the bottom of the
 * window. The out-of-flow track spans the whole chat column instead, which is
 * why the thumb geometry is computed rather than delegated to the browser.
 * These tests pin the proportional mapping in both directions: painting and
 * dragging must agree, or grabbing the bottom of the track would stop short of
 * the newest message.
 */
import { describe, expect, it } from "vitest";

import { MIN_THUMB_PX, scrollTopForThumbTop, thumbGeometry } from "../src/renderer/src/shared/lib/scrollbar";

/** An 800px track over a 400px viewport showing 1600px of transcript. */
const track = 800;
const viewport = 400;
const content = 1600;

describe("thumbGeometry", () => {
	it("draws no thumb when the transcript fits its viewport", () => {
		expect(thumbGeometry(track, viewport, viewport, 0).height).toBe(0);
		expect(thumbGeometry(track, viewport - 100, viewport, 0).height).toBe(0);
	});

	it("sizes the thumb by the visible fraction of the content", () => {
		const geometry = thumbGeometry(track, content, viewport, 0);
		expect(geometry.height).toBe(200);
		expect(geometry.travel).toBe(600);
		expect(geometry.range).toBe(1200);
	});

	it("puts the thumb at the top of the track for the oldest output", () => {
		expect(thumbGeometry(track, content, viewport, 0).top).toBe(0);
	});

	it("puts the thumb at the bottom of the track for the newest output", () => {
		// The track reaches the status bar, so the thumb has to reach its end there.
		expect(thumbGeometry(track, content, viewport, content - viewport).top).toBe(600);
	});

	it("moves the thumb proportionally in between", () => {
		expect(thumbGeometry(track, content, viewport, 600).top).toBe(300);
	});

	it("clamps rubber-band overscroll to the ends of the track", () => {
		expect(thumbGeometry(track, content, viewport, -80).top).toBe(0);
		expect(thumbGeometry(track, content, viewport, content).top).toBe(600);
	});

	it("keeps a long session's thumb grabbable", () => {
		// A hundred screens of output would otherwise leave a 8px sliver.
		expect(thumbGeometry(track, viewport * 100, viewport, 0).height).toBe(MIN_THUMB_PX);
	});

	it("never draws a thumb longer than its track", () => {
		// Just past the overflow threshold the ratio is close to 1.
		expect(thumbGeometry(track, viewport + 1, viewport, 0).height).toBeLessThanOrEqual(track);
	});

	it("has nothing to map in a zero-height track", () => {
		expect(thumbGeometry(0, content, viewport, 0).height).toBe(0);
	});
});

describe("scrollTopForThumbTop", () => {
	const { travel, range } = thumbGeometry(track, content, viewport, 0);

	it("maps the ends of the track onto the ends of the content", () => {
		expect(scrollTopForThumbTop(0, travel, range)).toBe(0);
		expect(scrollTopForThumbTop(travel, travel, range)).toBe(range);
	});

	it("maps the middle of the track onto the middle of the content", () => {
		expect(scrollTopForThumbTop(travel / 2, travel, range)).toBe(range / 2);
	});

	it("clamps a drag that leaves the track", () => {
		expect(scrollTopForThumbTop(-40, travel, range)).toBe(0);
		expect(scrollTopForThumbTop(travel + 40, travel, range)).toBe(range);
	});

	it("round-trips every position it paints", () => {
		// Painting and dragging share this mapping, so a thumb the reader grabs
		// where it is drawn must not move the content.
		for (const scrollTop of [0, 1, 300, 600, 1199, 1200]) {
			const geometry = thumbGeometry(track, content, viewport, scrollTop);
			expect(scrollTopForThumbTop(geometry.top, geometry.travel, geometry.range)).toBeCloseTo(scrollTop, 6);
		}
	});

	it("does not divide by a track with no travel", () => {
		expect(scrollTopForThumbTop(10, 0, range)).toBe(0);
		expect(scrollTopForThumbTop(10, travel, 0)).toBe(0);
	});
});
