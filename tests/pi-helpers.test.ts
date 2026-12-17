import { describe, expect, it } from "vitest";

import { matchForkEntry } from "../src/renderer/src/features/sessions/lib/fork";
import { diffPatchFromDetails } from "../src/renderer/src/features/chat/lib/tool-preview";
import { promptPositions, type TranscriptItem } from "../src/renderer/src/features/chat/lib/transcript";

/**
 * Pure helpers behind the pi capability surface: the fork button and the edit
 * diff hinge on small decisions (which fork point does a row mean, when does a
 * tool result carry a patch) that are cheap to pin down here and expensive to
 * debug in the UI.
 */
describe("matchForkEntry", () => {
	const points = [
		{ entryId: "e1", text: "run the tests" },
		{ entryId: "e2", text: "other" },
		{ entryId: "e3", text: "run the tests" },
	];

	it("prefers the newest point carrying the text", () => {
		expect(matchForkEntry(points, "run the tests")).toBe("e3");
	});

	it("counts back from the newest when a row says which copy it is", () => {
		// Undo has to address a specific copy: taking back the first "run the tests"
		// must not remove the one that came later.
		expect(matchForkEntry(points, "run the tests", 0)).toBe("e3");
		expect(matchForkEntry(points, "run the tests", 1)).toBe("e1");
	});

	it("clamps an out-of-range copy to the nearest real point", () => {
		// A compaction can drop part of the branch, so the row's number may be past
		// the prompts that survive; a dead button is worse than the closest answer.
		expect(matchForkEntry(points, "run the tests", 9)).toBe("e1");
	});

	it("returns nothing when the row has no matching point", () => {
		expect(matchForkEntry([{ entryId: "e1", text: "other" }], "run the tests")).toBeUndefined();
	});
});

describe("diffPatchFromDetails", () => {
	it("extracts a unified patch from edit's details", () => {
		const patch = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
		expect(diffPatchFromDetails({ patch })).toBe(patch);
	});

	it("yields nothing for results without a patch", () => {
		expect(diffPatchFromDetails(undefined)).toBeUndefined();
		expect(diffPatchFromDetails("edited")).toBeUndefined();
		expect(diffPatchFromDetails({ firstChangedLine: 1 })).toBeUndefined();
	});

	it("yields nothing for a blank patch", () => {
		expect(diffPatchFromDetails({ patch: "  \n" })).toBeUndefined();
	});
});

describe("promptPositions", () => {
	const row = (id: string, kind: TranscriptItem["kind"], text?: string): TranscriptItem => ({
		id,
		kind,
		text,
		timestamp: 0,
	});

	it("records how many later prompts carry the same text", () => {
		const items = [
			row("u1", "user", "run the tests"),
			row("a1", "assistant", "done"),
			row("u2", "user", "run the tests"),
			row("a2", "assistant", "done again"),
			row("u3", "user", "run the tests"),
		];
		// Counting from the newest keeps the newest row at 0 while history mounts
		// above it, which a count from the start could not promise.
		expect(promptPositions(items)).toEqual(
			new Map([
				["u3", 0],
				["u2", 1],
				["u1", 2],
			]),
		);
	});

	it("records nothing when every prompt is unique", () => {
		expect(promptPositions([row("u1", "user", "a"), row("u2", "user", "b")]).size).toBe(0);
	});

	it("ignores assistant rows carrying the same text", () => {
		const items = [row("u1", "user", "same"), row("a1", "assistant", "same")];
		expect(promptPositions(items).size).toBe(0);
	});
});
