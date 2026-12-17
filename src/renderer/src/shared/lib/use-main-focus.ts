/**
 * The main-column focus reading, wired to the page.
 *
 * The rules live in `main-focus.ts` so they can be reasoned about without a DOM;
 * this file only decides which gesture each event is and keeps the reducer's
 * state. One listener set for the whole shell: the split grid reads its answer,
 * so every cell agrees about it.
 */
import { useEffect, useRef, useState, type RefObject } from "react";

import { INITIAL_MAIN_FOCUS, reduceMainFocus, type FocusGesture } from "./main-focus";

/** Unlike an OS overlay, Tauri's controls and drag strip send pointer events
 * through the page. Moving the window should neither change panes nor wake pi. */
export function isWindowChromePress(event: Event): boolean {
	return (
		event.type === "pointerdown" &&
		event.target instanceof Element &&
		Boolean(event.target.closest("[data-tauri-drag-region]"))
	);
}

/** Whether an event's target sits inside `region`. */
function inside(region: HTMLElement | null, target: EventTarget | null): boolean {
	return Boolean(region?.contains(target as Node | null));
}

/**
 * Whether the main column holds the user's attention.
 *
 * `regionRef` is the column's element: a press inside it enters, a press anywhere
 * else in the window leaves. Presses are the only evidence used — the pointer
 * moving over a rail or the title strip is not a gesture, so passing over the
 * strip on the way to a window control leaves the answer alone.
 *
 * The title strip is also a native window-drag region, so the platform takes its
 * presses before the page sees them. A click there and a window drag are
 * deliberately not inferred from anything else: the shell cannot tell them apart
 * from a hover, and title-bar gestures must not change which part of the window
 * is considered active.
 *
 * The window's own focus does not decide the answer. A native window drag blurs
 * the window for the length of the move, and that must not take the tint away;
 * only a press the page can see moves the reading. The blur listener below is
 * only there to forget a press the page lost sight of.
 */
export function useMainFocus(regionRef: RefObject<HTMLElement | null>): boolean {
	// Keep the full reducer state in a ref so pointerdown/pointerup transitions
	// that leave `inColumn` unchanged never re-render the App root.
	const stateRef = useRef(INITIAL_MAIN_FOCUS);
	const [inColumn, setInColumn] = useState(INITIAL_MAIN_FOCUS.inColumn);

	useEffect(() => {
		const send = (gesture: FocusGesture) => {
			const next = reduceMainFocus(stateRef.current, gesture);
			stateRef.current = next;
			setInColumn((current) => (current === next.inColumn ? current : next.inColumn));
		};

		const onPointerDown = (event: PointerEvent) => {
			if (isWindowChromePress(event)) return;
			send({ kind: "pointerdown", inside: inside(regionRef.current, event.target) });
		};
		const onPointerUp = () => send({ kind: "pointerup" });
		// A press in flight when the window goes to the back never ends where the page
		// can see it; the next release must not be read as its second half.
		const onBlur = () => send({ kind: "blur" });
		const onCancel = () => send({ kind: "cancel" });
		const onDrop = (event: Event) => send({ kind: "drop", inside: inside(regionRef.current, event.target) });

		// Capture phase: a control that stops a press from bubbling must not hide it
		// from the reading, which is about where the press landed, not what it did.
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("pointerup", onPointerUp, true);
		document.addEventListener("pointercancel", onCancel, true);
		document.addEventListener("drop", onDrop, true);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("blur", onBlur);
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("pointerup", onPointerUp, true);
			document.removeEventListener("pointercancel", onCancel, true);
			document.removeEventListener("drop", onDrop, true);
		};
	}, [regionRef]);

	return inColumn;
}
