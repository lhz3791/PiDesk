/**
 * Scroll-following rules for the transcript.
 *
 * The transcript follows streaming output while the user is at the bottom.
 * Two failure modes shaped these rules:
 *
 * - A distance threshold alone is not enough: auto-scroll runs between frames,
 *   so a small manual scroll would be undone before the distance grew.
 * - Scroll events are not user intent. Chromium fires them for adjustments it
 *   makes itself (scroll anchoring, layout shifts from a re-rendered streaming
 *   block), so treating every scroll as "the user scrolled away" stopped
 *   following on its own while output was being generated.
 *
 * Following is therefore paused only by explicit gestures (wheel up, pointer or
 * touch drag), and any scroll event that lands at the bottom resumes it.
 */

/** Slack for "at the bottom", absorbing sub-pixel layout and rounding. */
export const BOTTOM_SLACK_PX = 8;

/** Native gutter width (`--scrollbar-size`); the inset chat thumb handles its own presses. */
export const SCROLLBAR_HIT_PX = 14;

interface ScrollMetrics {
	scrollHeight: number;
	scrollTop: number;
	clientHeight: number;
}

export function distanceFromBottom(metrics: ScrollMetrics): number {
	// Overscroll (touch rubber-banding) can make the raw value negative.
	return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);
}

/** Following resumes only when the scroll position (re)reaches the bottom. */
export function followsAfterScroll(metrics: ScrollMetrics): boolean {
	return distanceFromBottom(metrics) <= BOTTOM_SLACK_PX;
}

/**
 * Wheel input is decided from the gesture, not from its resulting scroll event:
 * an upward wheel always pauses following; a downward one resumes it only when
 * the list is already back at the bottom.
 */
export function followsAfterWheel(pinned: boolean, deltaY: number, metrics: ScrollMetrics): boolean {
	if (deltaY < 0) return false;
	return followsAfterScroll(metrics) || pinned;
}

/**
 * Touch flings and scrollbar drags emit no wheel events. Starting one away from
 * the bottom pauses following; starting at the bottom leaves the state alone.
 */
export function followsAfterGestureStart(pinned: boolean, metrics: ScrollMetrics): boolean {
	return followsAfterScroll(metrics) ? pinned : false;
}

/**
 * Whether a pointer press landed on the scrollbar gutter.
 *
 * A drag that starts at the bottom used to keep following, so every new token
 * yanked the thumb back to the bottom and the list could not be dragged away.
 * Presses on the gutter always stop following instead.
 */
export function isScrollbarPress(clientX: number, elementRight: number): boolean {
	const fromRight = elementRight - clientX;
	return fromRight >= 0 && fromRight <= SCROLLBAR_HIT_PX;
}

/** A transcript that fits its viewport cannot be scrolled away from. */
export function hasOverflow(metrics: ScrollMetrics): boolean {
	return metrics.scrollHeight > metrics.clientHeight;
}

/**
 * Whether the view is showing the newest message.
 *
 * Following counts as being at the bottom even on the frame before the
 * auto-scroll lands, so the "jump to latest" button does not flicker while
 * output streams in. Scroll events use the same answer to resume following —
 * and only to resume it: the browser fires them for its own adjustments too.
 */
export function isAtBottom(pinned: boolean, metrics: ScrollMetrics): boolean {
	return pinned || followsAfterScroll(metrics);
}
