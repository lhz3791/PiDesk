/**
 * Files dragged into the composer.
 *
 * A drag carries a path, not bytes: the composer shows the file's name and pi
 * receives the absolute path, so its own tools can open it. These tests pin the
 * pure half (building the prompt, deduplicating, recognising a file drag) and
 * the source-level half the panels and the bridge depend on.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
	addFileReferences,
	MAX_FILE_REFERENCES,
	promptWithFileReferences,
	type FileReference,
} from "../src/renderer/src/features/chat/lib/file-references";
import { FILE_DRAG_MIME, isFileDrag } from "../src/renderer/src/shared/lib/file-drag";
import { absolutePathOf, lastPathSegment } from "../src/renderer/src/shared/lib/path";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(`../src/${relative}`, import.meta.url)), "utf8");

const reference = (path: string): FileReference => ({ id: path, path, name: lastPathSegment(path) });

describe("addFileReferences", () => {
	it("appends new paths and keeps the existing ones", () => {
		const current = [reference("/w/a.ts")];
		const next = addFileReferences(current, ["/w/b.ts"]);
		expect(next.map((entry) => entry.path)).toEqual(["/w/a.ts", "/w/b.ts"]);
		expect(next[0]).toBe(current[0]);
	});

	it("skips a path that is already attached, however it arrives", () => {
		// An OS drop and an in-app drag of the same file both name one path.
		const current = [reference("/w/a.ts")];
		expect(addFileReferences(current, ["/w/a.ts", "/w/a.ts"])).toBe(current);
	});

	it("returns the same array when nothing is new, so React can skip the render", () => {
		const current = [reference("/w/a.ts")];
		expect(addFileReferences(current, [""])).toBe(current);
	});
});

describe("promptWithFileReferences", () => {
	it("puts the absolute paths above the user's own words", () => {
		const prompt = promptWithFileReferences("why does this fail?", [reference("/w/src/a.ts")]);
		expect(prompt).toBe("/w/src/a.ts\n\nwhy does this fail?");
	});

	it("sends the paths alone when the draft is empty", () => {
		// Dragging a file and pressing send is a complete request in itself.
		expect(promptWithFileReferences("   ", [reference("/w/a.ts"), reference("/w/b.ts")])).toBe("/w/a.ts\n/w/b.ts");
	});

	it("keeps the draft exactly as typed, blank lines included", () => {
		expect(promptWithFileReferences("a\n\nb\n", [reference("/w/a.ts")])).toBe("/w/a.ts\n\na\n\nb\n");
	});

	it("leaves a draft with no references untouched", () => {
		expect(promptWithFileReferences("  hi  ", [])).toBe("  hi  ");
	});
});

describe("file drags", () => {
	it("recognises an OS drop and an in-app drag", () => {
		expect(isFileDrag(["Files"])).toBe(true);
		expect(isFileDrag(["text/plain", FILE_DRAG_MIME])).toBe(true);
		expect(isFileDrag(["text/plain"])).toBe(false);
		expect(isFileDrag(null)).toBe(false);
	});

	it("names an in-app drag by a private mime type", () => {
		// A plain-text drag of a path would be indistinguishable from a text
		// selection, and the composer would swallow every such drop.
		expect(FILE_DRAG_MIME).toBe("application/x-pidesk-file");
	});
});

describe("lastPathSegment", () => {
	it("shows the last segment on either separator", () => {
		expect(lastPathSegment("/home/me/project/src/index.ts")).toBe("index.ts");
		expect(lastPathSegment("C:\\Users\\me\\project\\main.rs")).toBe("main.rs");
		expect(lastPathSegment("/home/me/project/")).toBe("project");
	});

	it("falls back to the whole path when there is no segment", () => {
		expect(lastPathSegment("/")).toBe("/");
	});
});

describe("absolutePathOf", () => {
	it("joins a repository-relative path onto its toplevel", () => {
		expect(absolutePathOf("/home/me/repo", "src/a.ts")).toBe("/home/me/repo/src/a.ts");
	});

	it("does not double a separator at either end", () => {
		expect(absolutePathOf("/home/me/repo/", "/src/a.ts")).toBe("/home/me/repo/src/a.ts");
	});
});

describe("composer wiring", () => {
	const composer = read("renderer/src/features/chat/components/Composer.tsx");

	it("shows the name and sends the path", () => {
		const chips = read("renderer/src/features/chat/components/DraftChips.tsx");
		expect(composer).toContain("promptWithFileReferences");
		expect(chips).toContain("composer-chip-name");
		expect(chips).toContain("title={reference.path}");
	});

	it("draws an image and a file as the same chip", () => {
		// One component for both, so a later tweak cannot split them again into a
		// thumbnail row and a pill row.
		const chips = read("renderer/src/features/chat/components/DraftChips.tsx");
		expect(chips.match(/<DraftChip/g)).toHaveLength(2);
		expect(chips).toContain("lead={<FileGlyph />}");
		expect(chips).toContain("<ZoomableImage");
		// The composer keeps one row for both kinds, not one per kind.
		expect(composer).toContain("<DraftChips");
		expect(composer.match(/<DraftChips/g)).toHaveLength(1);
	});

	it("treats an image as an attachment and reports unsupported dropped files", () => {
		expect(composer).toContain("isSupportedImageType(file.type)");
		expect(composer).toContain('t("composer.fileUnsupported"');
	});

	it("hands a rejected send its files back", () => {
		expect(composer).toContain("setFiles((current) => (current.length > 0 ? current : submittedFiles));");
	});

	it("lets the send through with files alone", () => {
		expect(composer).toContain("text.trim().length > 0 || images.length > 0 || files.length > 0");
	});
});

describe("composer limits and panel sources", () => {
	it("keeps the file limit generous but finite", () => {
		expect(MAX_FILE_REFERENCES).toBeGreaterThanOrEqual(10);
		expect(MAX_FILE_REFERENCES).toBeLessThanOrEqual(50);
	});

	it("makes files panel rows drag sources that name the file", () => {
		const panel = read("renderer/src/features/workspace/components/FilesPanel.tsx");
		expect(panel).toContain("startFileDrag(event, entry.path)");
		expect(panel).toContain("draggable");
	});

	it("makes git rows drag sources that join the repository toplevel", () => {
		const panel = read("renderer/src/features/workspace/components/GitPanel.tsx");
		expect(panel).toContain("absolutePathOf(repository, change.path)");
		// A deleted file has no path to hand pi any more.
		expect(panel).toContain('change.status !== "deleted"');
	});
});
