import { memo, useEffect, useRef } from "react";

import { scrollTopForThumbTop, thumbGeometry } from "../../../shared/lib/scrollbar";
import { revealScrollbar } from "../../../shared/lib/scroll-reveal";
import { holdWindowResize } from "../../../shared/lib/window-resize";

/**
 * The transcript's scrollbar, drawn outside the scroller.
 *
 * The transcript ends above the composer, so its native scrollbar would stop
 * there too; the reader could not drag to the bottom of the window. The track
 * therefore spans the whole chat column, down to the status bar, and the thumb
 * maps that height onto the shorter viewport (`lib/scrollbar.ts`). Scrolling
 * itself stays native: wheel, keys and touch still drive the transcript.
 *
 * The thumb is transparent until a gesture, like every other thumb in the app;
 * `lib/scroll-reveal.ts` puts `.is-scrolling` on the transcript for wheel and
 * key input, and a drag reveals it through `data-dragging`.
 */
export const TranscriptScrollbar = memo(function TranscriptScrollbar({
	target,
	setScrollTop,
	onDragStart,
}: {
	/** The scroll container whose position this bar mirrors. */
	target: React.RefObject<HTMLElement | null>;
	/** Applies a drag; the scroller owns the ref, so the bar never writes it. */
	setScrollTop: (top: number) => void;
	/** Called when a drag starts, so streaming output stops fighting the pointer. */
	onDragStart: () => void;
}) {
	const trackRef = useRef<HTMLDivElement | null>(null);
	const thumbRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const element = target.current;
		const track = trackRef.current;
		const thumb = thumbRef.current;
		if (!element || !track || !thumb) return;

		// On older WebKit only the offset needs sampling during scroll. The range
		// and travel change on resize, not on each wheel tick or pointer move.
		const nativeTimeline = CSS.supports("(timeline-scope: --chat) and (animation-timeline: --chat)");
		let travel = 0;
		let range = 0;
		let height = -1;
		const syncPosition = () => {
			if (!range) return;
			const progress = Math.min(1, Math.max(0, element.scrollTop / range));
			thumb.style.transform = `translateY(${progress * travel}px)`;
		};
		const measure = () => {
			if (document.hidden) return;
			const next = thumbGeometry(track.clientHeight, element.scrollHeight, element.clientHeight, 0);
			range = next.range;
			if (height !== next.height) {
				height = next.height;
				thumb.style.display = height ? "" : "none";
				thumb.style.height = `${height}px`;
			}
			if (travel !== next.travel) {
				travel = next.travel;
				thumb.style.setProperty("--thumb-travel", `${travel}px`);
			}
			if (!nativeTimeline) syncPosition();
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		observer.observe(track);
		if (element.firstElementChild) observer.observe(element.firstElementChild);
		document.addEventListener("visibilitychange", measure);
		if (!nativeTimeline) element.addEventListener("scroll", syncPosition, { passive: true });

		let pointer: number | null = null;
		let origin = 0;
		let top = 0;
		let frame = 0;
		// Hover and drag show the thumb at the window edge; keep the window from
		// being resized while either is active so the thumb stays grabbable.
		let hoverRelease: (() => void) | undefined;
		let dragRelease: (() => void) | undefined;
		const onEnter = () => {
			if (!hoverRelease) hoverRelease = holdWindowResize();
		};
		const onLeave = () => {
			hoverRelease?.();
			hoverRelease = undefined;
		};
		const onDown = (event: PointerEvent) => {
			if (pointer !== null || event.button !== 0 || !travel) return;
			event.preventDefault();
			const grab = event.clientY - thumb.getBoundingClientRect().top;
			origin = track.getBoundingClientRect().top + grab;
			pointer = event.pointerId;
			track.setPointerCapture(pointer);
			track.dataset.dragging = "true";
			dragRelease = holdWindowResize();
			onDragStart();
		};
		// A high-rate mouse can deliver several moves before one paint. Only the
		// latest position matters, using the current range even if output grew.
		const drag = () => {
			frame = 0;
			setScrollTop(scrollTopForThumbTop(top, travel, range));
		};
		const onMove = (event: PointerEvent) => {
			if (pointer !== event.pointerId) return;
			top = event.clientY - origin;
			if (!frame) frame = requestAnimationFrame(drag);
		};
		const onEnd = (event: PointerEvent) => {
			if (pointer !== event.pointerId) return;
			// The window's pointerup handler decides whether to resume following.
			// Apply the last move before that decision, even on a very short drag.
			if (frame) {
				cancelAnimationFrame(frame);
				drag();
			}
			pointer = null;
			delete track.dataset.dragging;
			revealScrollbar(element);
			// Release after the reveal hold is taken, so the resize border never
			// flickers back on for a frame between the drag and the reveal window.
			dragRelease?.();
			dragRelease = undefined;
		};
		thumb.addEventListener("pointerenter", onEnter);
		thumb.addEventListener("pointerleave", onLeave);
		track.addEventListener("pointerdown", onDown);
		track.addEventListener("pointermove", onMove);
		track.addEventListener("pointerup", onEnd);
		track.addEventListener("pointercancel", onEnd);
		return () => {
			observer.disconnect();
			document.removeEventListener("visibilitychange", measure);
			element.removeEventListener("scroll", syncPosition);
			hoverRelease?.();
			dragRelease?.();
			thumb.removeEventListener("pointerenter", onEnter);
			thumb.removeEventListener("pointerleave", onLeave);
			track.removeEventListener("pointerdown", onDown);
			track.removeEventListener("pointermove", onMove);
			track.removeEventListener("pointerup", onEnd);
			track.removeEventListener("pointercancel", onEnd);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [target, setScrollTop, onDragStart]);

	return (
		<div className="transcript-scrollbar" ref={trackRef} aria-hidden="true">
			<div className="transcript-scrollbar-thumb" ref={thumbRef} />
		</div>
	);
});
