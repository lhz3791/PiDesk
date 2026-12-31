import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { collapseRestoreDelta, isDisclosureStuck } from "./sticky-disclosure";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function viewportTopOf(scroller: HTMLElement): number {
	return scroller.getBoundingClientRect().top + scroller.clientTop;
}

/** Tracks whether an expanded disclosure header is pinned flush to the top of its
 * transcript scroller and restores scroll position when collapsing from a long body. */
export function useStickyDisclosure(open: boolean, enabled = true) {
	const chipRef = useRef<HTMLDivElement | null>(null);
	const stuckRef = useRef(false);
	const pendingRestore = useRef(false);
	const [stuck, setStuck] = useState(false);
	const active = open && enabled;

	const publishStuck = useCallback((next: boolean) => {
		if (stuckRef.current === next) return;
		stuckRef.current = next;
		setStuck(next);
	}, []);

	const prepareToggle = useCallback(
		(nextOpen: boolean) => {
			if (nextOpen || !active) {
				pendingRestore.current = false;
				return;
			}
			const chip = chipRef.current;
			const scroller = chip?.closest<HTMLElement>(".transcript");
			if (chip && scroller) {
				const rect = chip.getBoundingClientRect();
				pendingRestore.current = isDisclosureStuck({
					viewportTop: viewportTopOf(scroller),
					chipTop: rect.top,
					chipBottom: rect.bottom,
				});
			} else {
				pendingRestore.current = false;
			}
			publishStuck(false);
		},
		[active, publishStuck],
	);

	useIsomorphicLayoutEffect(() => {
		if (open || !pendingRestore.current) return;
		pendingRestore.current = false;
		const chip = chipRef.current;
		const scroller = chip?.closest<HTMLElement>(".transcript");
		if (!chip || !scroller) return;
		const delta = collapseRestoreDelta(viewportTopOf(scroller), chip.getBoundingClientRect().top);
		if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
	}, [open]);

	useEffect(() => {
		if (!active) {
			stuckRef.current = false;
			return;
		}
		const chip = chipRef.current;
		const scroller = chip?.closest<HTMLElement>(".transcript");
		if (!chip || !scroller) return;

		let frame = 0;
		const measure = () => {
			frame = 0;
			const rect = chip.getBoundingClientRect();
			publishStuck(
				isDisclosureStuck({
					viewportTop: viewportTopOf(scroller),
					chipTop: rect.top,
					chipBottom: rect.bottom,
				}),
			);
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(measure);
		};

		schedule();
		scroller.addEventListener("scroll", schedule, { passive: true });
		const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : undefined;
		observer?.observe(chip);
		observer?.observe(scroller);
		return () => {
			scroller.removeEventListener("scroll", schedule);
			observer?.disconnect();
			if (frame) cancelAnimationFrame(frame);
		};
	}, [active, publishStuck]);

	return { chipRef, sticky: active, stuck: active && stuck, prepareToggle };
}
