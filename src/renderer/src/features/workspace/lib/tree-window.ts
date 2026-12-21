/** Overscan keeps the next keyboard target mounted and lets short scrolls reuse
 * the same DOM. Long trees otherwise make even changing "inert" expensive. */
export const TREE_BUFFER = 12;

export interface TreeWindow {
	start: number;
	count: number;
	stride: number;
}

/**
 * Next window for a virtualized single-line tree.
 *
 * A window may stay put while it still covers the visible rows, but it must
 * recenter whenever the visible range escapes it. In particular, scrolling
 * back to the top has to restore `start: 0`; comparing the old and new starts
 * with a tolerance would leave the first rows unmounted under an empty
 * padding block.
 */
export function nextTreeWindow(
	prev: TreeWindow,
	rowCount: number,
	stride: number,
	viewportHeight: number,
	scrollTop: number,
): TreeWindow {
	if (!stride) return prev;
	const visible = Math.max(1, Math.ceil(viewportHeight / stride));
	const top = Math.max(0, Math.floor(Math.max(0, scrollTop) / stride));
	const count = visible + TREE_BUFFER * 2;
	const start = Math.max(0, Math.min(top - TREE_BUFFER, rowCount - count));
	const covers = top >= prev.start && top + visible <= prev.start + prev.count;
	if (prev.stride === stride && prev.count === count && covers) return prev;
	return { start, count, stride };
}
