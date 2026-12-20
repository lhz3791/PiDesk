/**
 * Jumping from the history outline into the transcript.
 *
 * The transcript is built from `get_messages`, which carries no entry ids, so the
 * outline's entry is matched to a transcript item by the text both sides share.
 * These cases pin the parts that make that match exact instead of fuzzy: the same
 * preview collapse on both sides, the item kind, and the timestamp as tie-breaker.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { transcriptTargetForRow, transcriptTargetsForRows } from "../src/renderer/src/features/history/lib/jump";
import type { TranscriptItem } from "../src/renderer/src/features/chat/model";
import { buildSessionTree, collapsePreview, type SessionTreeKind } from "../src/shared/domain/session-tree";

const at = (minute: number): string => new Date(Date.UTC(2024, 4, 1, 12, minute)).toISOString();

function item(id: string, kind: TranscriptItem["kind"], text: string, iso?: string): TranscriptItem {
	return { id, kind, text, timestamp: iso ? Date.parse(iso) : 0 };
}

const row = (kind: SessionTreeKind, preview: string, timestamp?: string) => ({ kind, preview, timestamp });

describe("transcriptTargetForRow", () => {
	it("uses the original disk entry even for duplicate or rewritten previews", () => {
		const items = [
			{ ...item("first", "user", "hello"), entryId: "a" },
			{ ...item("second", "user", "hello"), entryId: "b" },
			{ ...item("image", "user", ""), entryId: "c" },
		];
		const rows = ["b", "c", "d"].map((id) => ({ id, ...row("user", id === "c" ? "" : "hello") }));
		expect(transcriptTargetForRow(items, rows[0]!)).toBe("second");
		expect([...transcriptTargetsForRows(items, rows)]).toEqual([
			["b", "second"],
			["c", "image"],
		]);
	});
	it("matches a live turn by its own timestamp even without a text preview", () => {
		const message = { role: "user", timestamp: 1234, content: [{ type: "image" }] };
		const tree = buildSessionTree([{ type: "message", id: "a", message, timestamp: at(1) }], "a");
		const items = [{ ...item("image", "user", ""), timestamp: 1234 }];
		expect(transcriptTargetsForRows(items, tree.rows).get("a")).toBe("image");
	});
	it("does not jump to a newer copy of a compacted prompt", () => {
		const items = [item("recent", "user", "retry", at(22))];
		const older = { id: "old", ...row("user", "retry"), messageTimestamp: Date.parse(at(12)) };
		expect(transcriptTargetsForRows(items, [older]).has("old")).toBe(false);
	});
	it("matches a message whose whitespace collapsed to the same preview", () => {
		const items = [
			item("user-1", "user", "first"),
			item("assistant-2", "assistant", "The build runs\n\n  in two stages\nand then stops."),
		];

		expect(transcriptTargetForRow(items, row("assistant", "The build runs in two stages and then stops."))).toBe(
			"assistant-2",
		);
	});

	it("collapses a long message to the same 160 characters as the outline", () => {
		const text = `${"x".repeat(300)} tail`;
		const items = [item("assistant-1", "assistant", text)];

		expect(transcriptTargetForRow(items, row("assistant", collapsePreview(text)))).toBe("assistant-1");
	});

	it("only matches the item kind the entry is", () => {
		const items = [item("assistant-1", "assistant", "same words")];

		expect(transcriptTargetForRow(items, row("user", "same words"))).toBeUndefined();
	});

	it("picks the closest of two identical prompts", () => {
		const items = [
			item("user-1", "user", "run the tests", at(0)),
			item("assistant-2", "assistant", "done", at(1)),
			item("user-3", "user", "run the tests", at(40)),
		];

		expect(transcriptTargetForRow(items, row("user", "run the tests", at(41)))).toBe("user-3");
		expect(transcriptTargetForRow(items, row("user", "run the tests", at(1)))).toBe("user-1");
	});

	it("stays out of the way for entries the transcript rewrites", () => {
		// A compaction entry is shown as "context compacted", not as its summary, so
		// there is nothing honest to scroll to.
		const items = [item("notice-1", "notice", "Context compacted (12k tokens)")];

		expect(transcriptTargetForRow(items, row("compaction", "The user asked for a long task."))).toBeUndefined();
		expect(transcriptTargetForRow(items, row("branch", "The other approach was rejected."))).toBeUndefined();
	});

	it("lands the view without handing it back to the newest message", () => {
		// Following the newest output is the transcript's default, so a jump that only
		// called scrollIntoView would be undone by the next follow frame. The scroller
		// unpins first, and the list must go through it rather than around it.
		const scroller = readFileSync("src/renderer/src/features/chat/lib/use-stick-to-bottom.ts", "utf8");
		const jump = scroller.slice(scroller.indexOf("const scrollToElement = useCallback("));
		expect(jump.slice(0, jump.indexOf("element.scrollTop +="))).toContain("pinned.current = false");
		expect(jump).toContain("Math.max(16, (element.clientHeight - box.height) / 2)");

		const transcript = readFileSync("src/renderer/src/features/chat/components/Transcript.tsx", "utf8");
		expect(transcript).toContain("if (scrollTo) scrollTo(element);");

		const view = readFileSync("src/renderer/src/features/chat/components/TranscriptView.tsx", "utf8");
		expect(view).toContain("scrollTo={scrollToElement}");
	});

	it("ignores an entry with no text of its own", () => {
		const items = [item("assistant-1", "assistant", "")];

		expect(transcriptTargetForRow(items, row("assistant", ""))).toBeUndefined();
	});

	it("indexes all jumpable rows in one pass with identical tie-breaking", () => {
		const items = [
			item("user-1", "user", "run the tests", at(0)),
			item("assistant-2", "assistant", "all green", at(1)),
			item("user-3", "user", "run the tests", at(40)),
		];
		const rows = [
			{ id: "r1", ...row("user", "run the tests", at(1)) },
			{ id: "r2", ...row("assistant", "all green", at(1)) },
			{ id: "r3", ...row("user", "run the tests", at(41)) },
			{ id: "r4", ...row("compaction", "summary", at(42)) },
		];

		const targets = transcriptTargetsForRows(items, rows);
		expect(targets.get("r1")).toBe("user-1");
		expect(targets.get("r2")).toBe("assistant-2");
		expect(targets.get("r3")).toBe("user-3");
		expect(targets.has("r4")).toBe(false);
	});
});
