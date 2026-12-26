import { useLayoutEffect, useRef } from "react";

import { contextArcPath } from "./context";

/** Stop either motion at its visible angle so the next one can continue from there. */
export function rotateContextRing(path: Pick<SVGPathElement, "animate">, from: number, compacting: boolean) {
	const distance = compacting ? 1 : 1 - from;
	const animation = path.animate(
		[{ transform: `rotate(${from}turn)` }, { transform: `rotate(${from + distance}turn)` }],
		compacting
			? { duration: 900, iterations: Infinity, easing: "linear" }
			: { duration: 240 + 720 * distance, easing: "cubic-bezier(0.32, 0.45, 0.46, 1)" },
	);
	return () => {
		// Computed progress includes easing and wraps once per full revolution.
		const progress = animation.effect?.getComputedTiming().progress;
		animation.cancel();
		return progress == null ? 0 : (from + distance * progress) % 1;
	};
}

export function useContextRing(percent: number | null, compacting: boolean) {
	const fill = useRef<SVGPathElement>(null);
	const target = Math.min(100, Math.max(0, percent || 0));
	const displayed = useRef(target);
	const phase = useRef(0);

	// Keep the rotation independent of changes to the measured arc length.
	useLayoutEffect(() => {
		const path = fill.current;
		if (!path || (!compacting && phase.current === 0)) return;
		const motion = matchMedia("(prefers-reduced-motion: no-preference)");
		let stop: (() => number) | undefined;
		const sync = () => {
			if (motion.matches && (compacting || phase.current !== 0)) {
				stop = rotateContextRing(path, phase.current, compacting);
			} else {
				stop?.();
				stop = undefined;
				phase.current = 0;
			}
		};
		sync();
		motion.addEventListener("change", sync);
		return () => {
			motion.removeEventListener("change", sync);
			phase.current = stop?.() ?? 0;
		};
	}, [compacting]);

	// Interpolate the actual arc, including across the full-circle SVG boundary.
	// A late post-compaction reading retargets from the last frame on screen.
	useLayoutEffect(() => {
		const path = fill.current;
		if (!path) return;
		const from = displayed.current;
		if (Math.abs(from - target) < 1 || !matchMedia("(prefers-reduced-motion: no-preference)").matches) {
			displayed.current = target;
			path.setAttribute("d", contextArcPath(target));
			return;
		}
		const start = performance.now();
		const duration = compacting ? 220 : 540;
		let frame: number;
		const draw = (now: number) => {
			const progress = Math.max(0, Math.min(1, (now - start) / duration));
			const eased = progress * progress * (3 - 2 * progress);
			displayed.current = from + (target - from) * eased;
			path.setAttribute("d", contextArcPath(displayed.current));
			if (progress < 1) frame = requestAnimationFrame(draw);
		};
		draw(start);
		return () => cancelAnimationFrame(frame);
	}, [target, compacting]);

	return fill;
}
