/**
 * Geometry for the transcript's out-of-flow scrollbar.
 *
 * The transcript's viewport ends above the composer, but its track has to run
 * down to the status bar, which a native scrollbar cannot do: it would stop at
 * the composer's top edge. The thumb is therefore positioned from the scroller's
 * metrics, using the same linear rule as the browser - the ends of the track are
 * the ends of the content - so dragging to the bottom always shows the newest
 * line, and painting plus dragging cannot drift apart.
 */

/** Floor for the thumb, matching the native scrollbar rule in styles.css. */
export const MIN_THUMB_PX = 40;

interface ThumbGeometry {
	/** Thumb length in px; 0 when the content fits and no thumb is drawn. */
	height: number;
	/** Distance from the top of the track in px. */
	top: number;
	/** How far the thumb can travel: the track minus the thumb. */
	travel: number;
	/** Scroll range the thumb maps onto: the content minus the viewport. */
	range: number;
}

const NO_THUMB: ThumbGeometry = { height: 0, top: 0, travel: 0, range: 0 };

function clamp01(value: number): number {
	return Math.min(1, Math.max(0, value));
}

export function thumbGeometry(
	trackHeight: number,
	scrollHeight: number,
	clientHeight: number,
	scrollTop: number,
): ThumbGeometry {
	const range = Math.max(0, scrollHeight - clientHeight);
	if (range === 0 || trackHeight <= 0 || scrollHeight <= 0) return NO_THUMB;
	const height = Math.min(trackHeight, Math.max(MIN_THUMB_PX, (trackHeight * clientHeight) / scrollHeight));
	const travel = Math.max(0, trackHeight - height);
	// Overscroll (touch rubber-banding) can push the raw value past either end.
	return { height, top: clamp01(scrollTop / range) * travel, travel, range };
}

/**
 * Scroll position for a thumb dragged to `top`.
 *
 * The inverse of `thumbGeometry`'s `top`: grabbing the bottom of the track lands
 * on the newest output, grabbing the top on the oldest.
 */
export function scrollTopForThumbTop(top: number, travel: number, range: number): number {
	if (travel <= 0 || range <= 0) return 0;
	return clamp01(top / travel) * range;
}
