import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

/** What a pointer gesture on a modal scrim says about the press it belongs to. */
export type BackdropGesture =
	{ kind: "press"; onBackdrop: boolean } | { kind: "release"; onBackdrop: boolean } | { kind: "cancel" };

export interface BackdropState {
	/** Whether the gesture began on the scrim rather than inside the dialog. */
	startedOnBackdrop: boolean;
	/** Whether this release should dismiss the modal. */
	dismiss: boolean;
}

export const IDLE_BACKDROP: BackdropState = { startedOnBackdrop: false, dismiss: false };

/**
 * Tracks a press across a modal scrim.
 *
 * A click's target is the nearest common ancestor of the press and the release,
 * so a text selection that starts in a field and ends outside the dialog reports
 * the scrim as its target. Dismissing on that click threw the form away. Only a
 * press that both begins and ends on the scrim is an outside click; a release
 * that never started there stays inert.
 */
export function reduceBackdrop(state: BackdropState, gesture: BackdropGesture): BackdropState {
	switch (gesture.kind) {
		case "press":
			return { startedOnBackdrop: gesture.onBackdrop, dismiss: false };
		case "release":
			return { startedOnBackdrop: false, dismiss: state.startedOnBackdrop && gesture.onBackdrop };
		case "cancel":
			return IDLE_BACKDROP;
	}
}

/**
 * The scrim handlers that turn a press into a dismissal only when both ends land
 * on the scrim itself.
 */
export function useBackdropDismiss(dismiss: () => void): {
	onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onPointerCancel: () => void;
} {
	const press = useRef(IDLE_BACKDROP);
	return {
		onPointerDown: (event) => {
			press.current = reduceBackdrop(press.current, {
				kind: "press",
				onBackdrop: event.button === 0 && event.target === event.currentTarget,
			});
		},
		onPointerUp: (event) => {
			const next = reduceBackdrop(press.current, {
				kind: "release",
				onBackdrop: event.target === event.currentTarget,
			});
			press.current = next;
			if (next.dismiss) dismiss();
		},
		onPointerCancel: () => {
			press.current = reduceBackdrop(press.current, { kind: "cancel" });
		},
	};
}

/**
 * Runs `close` when Escape is pressed.
 *
 * Modals and viewer panes all need this; the guard lives here so each place that
 * closes on Escape does not grow its own copy of the listener and its cleanup.
 * `enabled: false` keeps a request in flight from being torn down mid-answer, and
 * `skipWhileTyping` keeps Escape inside a text field as text editing rather than
 * a dismissal.
 */
export function useEscapeToClose(
	close: () => void,
	{ enabled = true, skipWhileTyping = false }: { enabled?: boolean; skipWhileTyping?: boolean } = {},
): void {
	useEffect(() => {
		if (!enabled) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (skipWhileTyping) {
				const target = event.target as HTMLElement | null;
				if (target && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
			}
			close();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [close, enabled, skipWhileTyping]);
}

/**
 * Closes an open popover on Escape or on a press outside its box.
 *
 * The trigger's own click lands outside some popovers' boxes, so the outside
 * check runs on `pointerdown` (before that click) and treats anything outside as
 * a dismissal. The listeners exist only while the popover is open, so a closed
 * menu costs nothing.
 */
export function useDismissPopover(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void): void {
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			if (!ref.current?.contains(event.target as Node)) close();
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") close();
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open, ref, close]);
}
