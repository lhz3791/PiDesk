/** Target offset from the scroller's top edge after collapsing a stuck header. */
export const COLLAPSE_RESTORE_TOP_PX = 4;

export interface StickyBounds {
	/** Top edge of the transcript scrollport (border-box top + clientTop). */
	viewportTop: number;
	chipTop: number;
	chipBottom: number;
}

/** True while a disclosure's top scrolled past the viewport edge and its body is still in view. */
export function isDisclosureStuck({ viewportTop, chipTop, chipBottom }: StickyBounds): boolean {
	return chipTop < viewportTop - 1 && chipBottom > viewportTop;
}

/** Scroll delta that brings a collapsed header back near the top edge of the viewport. */
export function collapseRestoreDelta(viewportTop: number, chipTop: number): number {
	const targetTop = viewportTop + COLLAPSE_RESTORE_TOP_PX;
	return chipTop < targetTop ? chipTop - targetTop : 0;
}
