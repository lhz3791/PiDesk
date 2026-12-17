/**
 * Modal scrims dismiss only a press that starts and ends on the scrim.
 *
 * A click's target is the nearest common ancestor of the press and the release,
 * so dragging a text selection out of an input made the scrim the click target
 * and closed the provider form mid-edit. These tests pin the press/release rule,
 * and keep every modal going through the one scrim component that implements it.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
	IDLE_BACKDROP,
	reduceBackdrop,
	type BackdropGesture,
	type BackdropState,
} from "../src/renderer/src/shared/lib/use-dismiss";
import { walkRenderer } from "./helpers/layout";

function run(...gestures: BackdropGesture[]): BackdropState {
	return gestures.reduce(reduceBackdrop, IDLE_BACKDROP);
}

describe("modal backdrop", () => {
	it("dismisses a press that begins and ends on the scrim", () => {
		expect(run({ kind: "press", onBackdrop: true }, { kind: "release", onBackdrop: true }).dismiss).toBe(true);
	});

	it("keeps the form when a drag that started inside ends on the scrim", () => {
		// The provider form is the case that exposed this: selecting a model id and
		// letting go outside the dialog dispatches a click on the backdrop.
		const after = run({ kind: "press", onBackdrop: false }, { kind: "release", onBackdrop: true });
		expect(after.dismiss).toBe(false);
		expect(after.startedOnBackdrop).toBe(false);
	});

	it("keeps it when a press on the scrim ends inside the dialog", () => {
		expect(run({ kind: "press", onBackdrop: true }, { kind: "release", onBackdrop: false }).dismiss).toBe(false);
	});

	it("forgets a cancelled press instead of reading the next release", () => {
		const cancelled = run({ kind: "press", onBackdrop: true }, { kind: "cancel" });
		expect(cancelled).toEqual(IDLE_BACKDROP);
		expect(reduceBackdrop(cancelled, { kind: "release", onBackdrop: true }).dismiss).toBe(false);
	});

	it("is the only place a modal scrim is drawn", () => {
		const root = fileURLToPath(new URL("..", import.meta.url));
		const scrims = walkRenderer().filter(
			(file) => file.endsWith(".tsx") && readFileSync(file, "utf8").includes('"dialog-backdrop"'),
		);
		expect(scrims.map((file) => relative(root, file).replaceAll("\\", "/"))).toEqual([
			"src/renderer/src/shared/ui/DialogBackdrop.tsx",
		]);
	});
});
