/**
 * Where the user is working, narrowed from the whole window to the main column.
 *
 * The window's own focus says nothing about which part of it the user is in: the
 * session rail, the workspace rail and the title strip all belong to the focused
 * window, so clicking there left the shell claiming a column the user had already
 * turned away from — the split grid kept its tint. The gestures below are what
 * the page observes, and the reducer turns them into the one answer the grid
 * reads.
 *
 * Opening a session from the rail returns attention to the column. Hover and
 * window focus changes leave it alone. The title strip is the exception the
 * page cannot read: it is a native window-drag region, so the platform takes its
 * presses before Chromium dispatches them, and a click there is invisible. That
 * is deliberate ground to leave alone rather than infer from the pointer entering
 * the strip — hovering past it is not a click, and reading it as one cleared the
 * tint whenever the pointer crossed the top of the window. A title-bar click or
 * a window drag therefore changes nothing here.
 */

/** The input the renderer can observe. */
export type FocusGesture =
	/** A press the page saw; `inside` is whether it landed in the column. */
	| { kind: "pointerdown"; inside: boolean }
	/** The user activated a conversation from the session rail. */
	| { kind: "session-open" }
	/** A press ending. With no press of ours in flight it began outside the page. */
	| { kind: "pointerup" }
	/** A press the window took over — a lost pointer, a native drag — so nothing ended. */
	| { kind: "cancel" }
	/** A drag dropped in the app; `inside` is whether it landed in the column. */
	| { kind: "drop"; inside: boolean }
	/** The window went to the back. */
	| { kind: "blur" };

export interface MainFocusState {
	/** Whether the user is working in the main column. */
	inColumn: boolean;
	/** Whether the page saw the press of the gesture still in flight. */
	pressed: boolean;
}

export const INITIAL_MAIN_FOCUS: MainFocusState = { inColumn: true, pressed: false };

/**
 * The state after one gesture.
 *
 * Entering and leaving are both immediate: a press in the column is the user
 * taking over, and a press on a rail is the user leaving. Only `pointerup` needs
 * the press/press-less distinction, so it is the only place the `pressed` flag
 * is read.
 */
export function reduceMainFocus(state: MainFocusState, gesture: FocusGesture): MainFocusState {
	switch (gesture.kind) {
		case "pointerdown":
			return { inColumn: gesture.inside, pressed: true };
		case "session-open":
			return { inColumn: true, pressed: false };
		case "pointerup":
			// A press the page saw already decided where it landed. A release without
			// one began outside the page — on a native window control, or on the title
			// strip, whose drag can end over the page — and so says nothing about the
			// column beyond the fact that this window is now the one being used. It
			// must not be read as leaving: clicking or dragging the title bar leaves
			// the reading alone.
			return state.pressed ? { ...state, pressed: false } : state;
		case "cancel":
			// The gesture never ended where the page could see it, so it is no
			// evidence about the column; the next release must not be read as its half.
			return { ...state, pressed: false };
		case "drop":
			return gesture.inside ? { inColumn: true, pressed: false } : state;
		case "blur":
			// A window drag blurs the window; the answer must not move with it. Only
			// the press flag is dropped, so a release after the window comes back is not
			// mistaken for the end of a gesture that the page lost sight of.
			return { ...state, pressed: false };
	}
}
