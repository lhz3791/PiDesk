/**
 * Where the user is working, inside the window.
 *
 * The answer cannot come from the window's own focus: clicking a rail leaves the
 * window focused while the user has turned away from the column, so the split
 * grid kept its tint. These tests pin the gestures that decide it. The title
 * strip is a native drag region whose presses never reach the page, and the shell
 * deliberately does not infer a gesture from the pointer entering it: clicking or
 * dragging the title bar must change nothing.
 */
import { describe, expect, it } from "vitest";

import {
	INITIAL_MAIN_FOCUS,
	reduceMainFocus,
	type FocusGesture,
	type MainFocusState,
} from "../src/renderer/src/shared/lib/main-focus";

/** Folds a gesture list, which is how the hook feeds the reducer. */
function run(...gestures: FocusGesture[]): MainFocusState {
	return gestures.reduce(reduceMainFocus, INITIAL_MAIN_FOCUS);
}

/** A window where the user last worked in the column. */
const atColumn: MainFocusState = { inColumn: true, pressed: false };

describe("main column focus", () => {
	it("starts by trusting the column", () => {
		// Nothing has been pressed yet, so the app opens on the conversation rather
		// than on whichever rail happens to sit under a resting pointer.
		expect(INITIAL_MAIN_FOCUS).toEqual({ inColumn: true, pressed: false });
	});

	it("leaves the column when a press lands anywhere else in the window", () => {
		// This is the case the window's own focus never notices: the rail is part of
		// the focused window, but typing does not go there.
		const after = run({ kind: "pointerdown", inside: false });
		expect(after.inColumn).toBe(false);
	});

	it("enters the column on a press inside it", () => {
		const away = run({ kind: "pointerdown", inside: false }, { kind: "pointerup" });
		expect(away.inColumn).toBe(false);
		expect(reduceMainFocus(away, { kind: "pointerdown", inside: true }).inColumn).toBe(true);
	});

	it("ignores a release nobody pressed for", () => {
		// A release with no press of ours in flight is a press on something the page
		// never saw — a native window control, or a title-bar drag that ended over the
		// page. It says nothing about where the user is, and guessing "outside the
		// column" from it would make dragging or clicking the title bar clear the tint.
		expect(run({ kind: "pointerup" })).toEqual(INITIAL_MAIN_FOCUS);
		expect(reduceMainFocus(atColumn, { kind: "pointerup" })).toBe(atColumn);
		// A press the page did see is not that gesture: it already decided where it
		// landed, and the release must not overrule it.
		const inColumn = run({ kind: "pointerdown", inside: true }, { kind: "pointerup" });
		expect(inColumn.inColumn).toBe(true);
	});

	it("leaves the answer alone when the window loses focus", () => {
		// A native title-bar drag blurs the window for the length of the move. The
		// column must stay where the last press put it; only the press flag is
		// dropped, so the release after the drag is not read as a second half.
		const withPress = reduceMainFocus(atColumn, { kind: "blur" });
		expect(withPress).toEqual({ inColumn: true, pressed: false });
		const away = run({ kind: "pointerdown", inside: false }, { kind: "pointerup" });
		expect(reduceMainFocus(away, { kind: "blur" }).inColumn).toBe(false);
		// A press inside the column is the way back.
		expect(reduceMainFocus(away, { kind: "pointerdown", inside: true }).inColumn).toBe(true);
	});

	it("restores the selected pane when a sidebar click opens a session", () => {
		const away = run({ kind: "pointerdown", inside: false }, { kind: "pointerup" });
		const focused = reduceMainFocus(away, { kind: "session-open" });
		expect(focused).toEqual(atColumn);
		expect(reduceMainFocus(focused, { kind: "pointerdown", inside: false }).inColumn).toBe(false);
	});

	it("keeps an ordinary rail click from putting the column back", () => {
		// The rail press already decided the user is outside; a release and a later
		// refocus must not undo it.
		const away = run({ kind: "pointerdown", inside: false }, { kind: "pointerup" });
		expect(away.inColumn).toBe(false);
		expect(reduceMainFocus(away, { kind: "blur" }).inColumn).toBe(false);
	});

	it("takes a drag dropped into the column as an arrival", () => {
		// A drag's press deliberately began in the rail, so the drop is the only part
		// of that gesture the column sees — and dropping a session on it is aiming at
		// it. A drop that missed changes nothing.
		expect(run({ kind: "pointerdown", inside: false }, { kind: "drop", inside: true }).inColumn).toBe(true);
		expect(run({ kind: "pointerdown", inside: false }, { kind: "drop", inside: false }).inColumn).toBe(false);
	});

	it("forgets a press that was cancelled", () => {
		// A cancelled pointer ended where the page could not see it, so it says
		// nothing about the column — but the next release must not be treated as its
		// second half either.
		const cancelled = run({ kind: "pointerdown", inside: true }, { kind: "cancel" });
		expect(cancelled).toEqual({ inColumn: true, pressed: false });
		expect(reduceMainFocus(cancelled, { kind: "pointerup" })).toEqual(cancelled);
	});
});
