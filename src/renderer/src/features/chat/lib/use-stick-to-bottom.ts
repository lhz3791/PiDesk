import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import {
	distanceFromBottom,
	followsAfterGestureStart,
	followsAfterScroll,
	followsAfterWheel,
	hasOverflow,
	isAtBottom,
	isScrollbarPress,
} from "../../../shared/lib/stick-to-bottom";

/**
 * Scroll state for a transcript that follows new output.
 *
 * `atBottom` is React state because the composer shows a jump-to-latest button
 * while it is false; it is published only when it flips, so scrolling a long
 * transcript does not re-render it.
 */
interface TranscriptScroller<T extends HTMLElement> {
	ref: RefObject<T | null>;
	/** False while the user is reading older output. */
	atBottom: boolean;
	/** Scrolls to the newest message and resumes following. */
	scrollToBottom: () => void;
	/**
	 * Brings an element into view and stops following: a jump is the reader leaving
	 * the newest message on purpose, and following would pull the view back.
	 */
	scrollToElement: (target: HTMLElement) => void;
	/** Sets the scroll position; the custom scrollbar drags through this. */
	setScrollTop: (top: number) => void;
	/** Pauses following while the reader drags the transcript's scrollbar. */
	beginScrollbarDrag: () => void;
}

/** Collapsed disclosures that the reader opens to read downward from the header. */
export const EXPANDING_DISCLOSURE_SELECTOR =
	'.tool-chip-header[aria-expanded="false"], .tool-chip-preview, .thinking:not([open]) > summary';

export function isExpandingDisclosure(target: EventTarget | null): boolean {
	return (
		typeof Element !== "undefined" &&
		target instanceof Element &&
		target.closest(EXPANDING_DISCLOSURE_SELECTOR) !== null
	);
}

/** Keeps a scroll container pinned to the bottom unless the user scrolled away. */
export function useStickToBottom<T extends HTMLElement>(deps: unknown[]): TranscriptScroller<T> {
	const ref = useRef<T | null>(null);
	const pinned = useRef(true);
	const draggingScrollbar = useRef(false);
	const landedInDrag = useRef(false);
	const frame = useRef(0);
	const measureFrame = useRef(0);
	const scrollToBottomFrame = useRef<() => void>(() => {});
	const [atBottom, setAtBottom] = useState(true);
	const atBottomRef = useRef(true);

	// Nothing here depends on render state, so the first closure is the only one
	// the effect needs.
	const publishAtBottom = useCallback((value: boolean) => {
		if (atBottomRef.current === value) return;
		atBottomRef.current = value;
		setAtBottom(value);
	}, []);

	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		let touchY: number | undefined;
		let pullingAway = false;

		const metrics = () => ({
			scrollHeight: element.scrollHeight,
			scrollTop: element.scrollTop,
			clientHeight: element.clientHeight,
		});

		// ResizeObserver runs after layout, before paint. Scrolling here avoids
		// presenting a stale frame and then compositing the entire viewport again.
		// Only scrollTop changes, never the dimensions watched by the observer.
		const follow = () => {
			if (frame.current) cancelAnimationFrame(frame.current);
			frame.current = 0;
			// WebView may resize between touchstart and the first touchmove.
			// Leave the viewport under the finger until the gesture ends.
			if (document.hidden || touchY !== undefined) return;
			const current = metrics();
			if (!hasOverflow(current)) pinned.current = true;
			if (pinned.current && !draggingScrollbar.current && distanceFromBottom(current) >= 1) {
				element.scrollTop = current.scrollHeight;
			}
			publishAtBottom(isAtBottom(pinned.current, current));
		};
		const schedule = () => {
			if (!frame.current && !document.hidden) frame.current = requestAnimationFrame(follow);
		};
		scrollToBottomFrame.current = schedule;

		// Reading `scrollHeight` flushes pending layout, and a drag emits one scroll
		// event per pointer move. Measure once per frame instead of once per event,
		// so dragging a long transcript does not turn into a layout flush per pixel.
		const measure = () => {
			measureFrame.current = 0;
			const current = metrics();
			// The first few pixels of a touch drag are inside the bottom slack.
			if (!pullingAway) pinned.current = isAtBottom(pinned.current, current);
			if (pinned.current && draggingScrollbar.current) landedInDrag.current = true;
			publishAtBottom(isAtBottom(pinned.current, current));
		};

		// Scroll events are not user intent: the browser also fires them when it
		// adjusts the position itself (scroll anchoring, a re-rendered streaming
		// block). They may resume following, never pause it.
		const onScroll = () => {
			// A scroll cannot unpin by itself. The earlier gesture handlers
			// already cleared pinned when this is a real departure from the tail.
			if (pinned.current && !draggingScrollbar.current) return;
			if (!measureFrame.current) measureFrame.current = requestAnimationFrame(measure);
		};

		// The wheel gesture is handled before its scroll event so an upward scroll
		// cannot be undone by the auto-scroll frame already in flight.
		const onWheel = (event: WheelEvent) => {
			const current = metrics();
			pinned.current = followsAfterWheel(pinned.current, event.deltaY, current);
			publishAtBottom(isAtBottom(pinned.current, current));
			if (pinned.current) schedule();
		};

		const unpinForDisclosure = () => {
			pinned.current = false;
			if (frame.current) {
				cancelAnimationFrame(frame.current);
				frame.current = 0;
			}
			publishAtBottom(false);
		};

		const onPointerDown = (event: PointerEvent) => {
			// Native panning cancels pointer events before the finger lifts.
			if (event.pointerType === "touch") return;
			if (isScrollbarPress(event.clientX, element.getBoundingClientRect().right)) {
				// A drag that starts at the bottom must not be fought by auto-scroll,
				// so stay paused until the button is released.
				draggingScrollbar.current = true;
				landedInDrag.current = false;
				pinned.current = false;
				// The thumb is captured, so the pointer leaves the content: publish
				// the position once here instead of on every scroll event.
				publishAtBottom(followsAfterScroll(metrics()));
				return;
			}
			// Opening a collapsed tool group at the bottom should grow downward from
			// the header the user clicked, not yank the header off the top of the view.
			if (isExpandingDisclosure(event.target)) {
				unpinForDisclosure();
				return;
			}
			const current = metrics();
			pinned.current = followsAfterGestureStart(pinned.current, current);
			publishAtBottom(isAtBottom(pinned.current, current));
		};

		// Capture phase runs before React toggles `aria-expanded`, covering mouse,
		// touch taps after `touchend`, and keyboard Enter/Space activation.
		const onClickCapture = (event: MouseEvent) => {
			if (isExpandingDisclosure(event.target)) unpinForDisclosure();
		};

		const onPointerUp = () => {
			if (!draggingScrollbar.current) return;
			draggingScrollbar.current = false;
			// Reaching the bottom during the drag resumes following even if the
			// output grew again before the button was released; stopping short
			// keeps the view where the user left it.
			const current = metrics();
			pinned.current = landedInDrag.current || followsAfterScroll(current);
			landedInDrag.current = false;
			publishAtBottom(isAtBottom(pinned.current, current));
			if (pinned.current) schedule();
		};

		const onTouchStart = (event: TouchEvent) => {
			touchY = event.touches[0]?.clientY;
			const current = metrics();
			pinned.current = followsAfterGestureStart(pinned.current, current);
			publishAtBottom(isAtBottom(pinned.current, current));
		};

		// Moving the finger down reveals older messages. Pause before a resize
		// from streaming or unfolding a history page can undo the native scroll.
		const onTouchMove = (event: TouchEvent) => {
			const y = event.touches[0]?.clientY;
			if (y === undefined || touchY === undefined || y === touchY) return;
			pullingAway = y > touchY;
			touchY = y;
			if (pullingAway) pinned.current = false;
		};

		const onTouchEnd = (event: TouchEvent) => {
			touchY = event.touches[0]?.clientY;
			if (touchY !== undefined) return;
			pullingAway = false;
			if (isExpandingDisclosure(event.target)) {
				unpinForDisclosure();
				return;
			}
			const current = metrics();
			// A tap may have held back several streamed lines without a drag.
			pinned.current = isAtBottom(pinned.current, current);
			publishAtBottom(pinned.current);
			if (pinned.current) schedule();
		};

		// Height changes are the real trigger for following: streamed text, an
		// image finishing decode, a tool chip growing. Watching the content node
		// keeps up even when React state is reused and no re-render happens. The
		// container is watched as well, because the composer below it takes its own
		// row: a draft growing to several lines shrinks the viewport without
		// touching the content.
		const content = element.firstElementChild ?? element;
		const observer = new ResizeObserver(follow);
		document.addEventListener("visibilitychange", follow);
		observer.observe(element);
		observer.observe(content);

		element.addEventListener("scroll", onScroll, { passive: true });
		element.addEventListener("wheel", onWheel, { passive: true });
		element.addEventListener("pointerdown", onPointerDown, { passive: true });
		element.addEventListener("click", onClickCapture, true);
		element.addEventListener("touchstart", onTouchStart, { passive: true });
		element.addEventListener("touchmove", onTouchMove, { passive: true });
		element.addEventListener("touchend", onTouchEnd, { passive: true });
		element.addEventListener("touchcancel", onTouchEnd, { passive: true });
		window.addEventListener("pointerup", onPointerUp);
		// A cancelled pointer (the window losing it mid-drag) must end the drag too,
		// or following would stay paused for the rest of the session.
		window.addEventListener("pointercancel", onPointerUp);
		return () => {
			element.removeEventListener("scroll", onScroll);
			element.removeEventListener("wheel", onWheel);
			element.removeEventListener("pointerdown", onPointerDown);
			element.removeEventListener("click", onClickCapture, true);
			element.removeEventListener("touchstart", onTouchStart);
			element.removeEventListener("touchmove", onTouchMove);
			element.removeEventListener("touchend", onTouchEnd);
			element.removeEventListener("touchcancel", onTouchEnd);
			window.removeEventListener("pointerup", onPointerUp);
			window.removeEventListener("pointercancel", onPointerUp);
			document.removeEventListener("visibilitychange", follow);
			observer.disconnect();
			if (frame.current) cancelAnimationFrame(frame.current);
			if (measureFrame.current) cancelAnimationFrame(measureFrame.current);
			frame.current = 0;
			measureFrame.current = 0;
		};
	}, [publishAtBottom]);

	useEffect(() => {
		// Replacing a transcript with one of equal height need not trigger resize.
		scrollToBottomFrame.current();
		// The caller owns the dependency list; it is intentionally dynamic.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, deps);

	const scrollToBottom = useCallback(() => {
		const element = ref.current;
		if (!element) return;
		pinned.current = true;
		draggingScrollbar.current = false;
		const reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
		element.scrollTo({ top: element.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" });
		publishAtBottom(true);
	}, [publishAtBottom]);

	const scrollToElement = useCallback(
		(target: HTMLElement) => {
			const element = ref.current;
			if (!element) return;
			pinned.current = false;
			draggingScrollbar.current = false;
			// A follow frame may already be in flight from the last streamed line; it
			// would undo the jump on the next paint.
			if (frame.current) {
				cancelAnimationFrame(frame.current);
				frame.current = 0;
			}
			// Scroll only the owning pane. Centre short messages and keep the first
			// line of a long reply visible even when it spans several screens.
			const box = target.getBoundingClientRect();
			const inset = Math.max(16, (element.clientHeight - box.height) / 2);
			element.scrollTop += box.top - element.getBoundingClientRect().top - inset;
			publishAtBottom(false);
		},
		[publishAtBottom],
	);

	// The custom scrollbar sits outside the scroller, so its presses never reach the
	// listener above. It opens the same drag state; the window `pointerup` in the
	// effect closes it and decides from the landing position whether to follow again.
	const beginScrollbarDrag = useCallback(() => {
		const element = ref.current;
		if (!element) return;
		draggingScrollbar.current = true;
		landedInDrag.current = false;
		pinned.current = false;
		publishAtBottom(
			followsAfterScroll({
				scrollHeight: element.scrollHeight,
				scrollTop: element.scrollTop,
				clientHeight: element.clientHeight,
			}),
		);
	}, [publishAtBottom]);

	const setScrollTop = useCallback((top: number) => {
		const element = ref.current;
		if (element) element.scrollTop = top;
	}, []);

	return { ref, atBottom, scrollToBottom, scrollToElement, setScrollTop, beginScrollbarDrag };
}
