import { useEffect, useRef, useState } from "react";

/**
 * The viewport width at which the shell switches to the compact (phone) layout.
 *
 * The stylesheet carries the same breakpoint. Below it the side rails stop
 * taking columns and become overlay drawers, so this is also the point where
 * App starts them folded and the titlebar shows its two drawer buttons.
 */
export const COMPACT_LAYOUT_QUERY = "(max-width: 860px)";

/**
 * Tracks the compact layout as a boolean, re-rendering when the window crosses it.
 *
 * `onLayoutChange` runs from the media query's own listener, not from an effect
 * body: App uses it to reset the two drawers as the shell changes shape, and a
 * synchronous state write in an effect would only add a render of its own.
 */
export function useCompactLayout(onLayoutChange?: (compact: boolean) => void): boolean {
	const [compact, setCompact] = useState(
		() => typeof window !== "undefined" && window.matchMedia(COMPACT_LAYOUT_QUERY).matches,
	);
	const callback = useRef(onLayoutChange);
	useEffect(() => {
		callback.current = onLayoutChange;
	}, [onLayoutChange]);

	useEffect(() => {
		// `matchMedia`, not a resize listener: the query is the same one the
		// stylesheet uses, so React and CSS cannot disagree about the breakpoint.
		const query = window.matchMedia(COMPACT_LAYOUT_QUERY);
		const onChange = () => {
			callback.current?.(query.matches);
			setCompact(query.matches);
		};
		onChange();
		query.addEventListener("change", onChange);
		return () => query.removeEventListener("change", onChange);
	}, []);

	return compact;
}
