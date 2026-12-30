import { useEffect, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from "react";

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// 320ms glide plus a brief visual settle pause before closing a single-section popover.
export const TAB_SETTLE_MS = 480;

export function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function findActiveItem(track: HTMLElement): HTMLElement | null {
	for (const child of Array.from(track.children)) {
		if (!(child instanceof HTMLElement) || child.classList.contains("tab-indicator")) continue;
		if (
			child.dataset.active === "true" ||
			child.getAttribute("aria-selected") === "true" ||
			child.querySelector<HTMLInputElement>("input:checked") !== null
		) {
			return child;
		}
	}
	return null;
}

export interface TabTrackProps extends HTMLAttributes<HTMLDivElement> {
	/** Changing this value glides the indicator pill to the newly active item. */
	activeKey: string | number | boolean;
	children: ReactNode;
}

/**
 * Shared container for segmented controls and pill tab bars.
 * Measures the active child via offset coordinates so the pill glides across
 * variable widths, wrapped flex rows, and 2D grids without animating on mount.
 */
export function TabTrack({ activeKey, className, children, ...rest }: TabTrackProps) {
	const trackRef = useRef<HTMLDivElement | null>(null);
	const indicatorRef = useRef<HTMLSpanElement | null>(null);
	const positioned = useRef(false);
	const frame = useRef<number | null>(null);

	const place = (animate: boolean) => {
		const track = trackRef.current;
		const indicator = indicatorRef.current;
		if (!track || !indicator) return;
		const target = findActiveItem(track);
		if (!target || target.offsetWidth === 0 || target.offsetHeight === 0) {
			delete track.dataset.sliding;
			delete indicator.dataset.animate;
			positioned.current = false;
			return;
		}
		if (animate && positioned.current) {
			indicator.dataset.animate = "true";
		} else {
			delete indicator.dataset.animate;
		}
		indicator.style.transform = `translate3d(${target.offsetLeft}px, ${target.offsetTop}px, 0)`;
		indicator.style.width = `${target.offsetWidth}px`;
		indicator.style.height = `${target.offsetHeight}px`;
		track.dataset.sliding = "true";
		positioned.current = true;
		if (!animate && typeof requestAnimationFrame === "function") {
			if (frame.current !== null) cancelAnimationFrame(frame.current);
			frame.current = requestAnimationFrame(() => {
				frame.current = null;
				if (positioned.current && indicatorRef.current) indicatorRef.current.dataset.animate = "true";
			});
		}
	};

	useIsoLayoutEffect(() => {
		place(positioned.current);
	}, [activeKey]);

	useEffect(() => {
		const track = trackRef.current;
		if (!track || typeof ResizeObserver === "undefined") return;
		let lastW = track.offsetWidth;
		let lastH = track.offsetHeight;
		const observer = new ResizeObserver(() => {
			if (track.offsetWidth === lastW && track.offsetHeight === lastH) return;
			lastW = track.offsetWidth;
			lastH = track.offsetHeight;
			place(false);
		});
		observer.observe(track);
		return () => {
			observer.disconnect();
			if (frame.current !== null && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(frame.current);
				frame.current = null;
			}
		};
	}, []);

	return (
		<div {...rest} ref={trackRef} className={className ? `tab-track ${className}` : "tab-track"}>
			<span className="tab-indicator" aria-hidden="true" ref={indicatorRef} />
			{children}
		</div>
	);
}
