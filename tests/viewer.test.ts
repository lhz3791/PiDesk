/**
 * The file and diff viewer.
 *
 * The parsing and formatting helpers are pinned directly; the presentational
 * parts (DiffView, FilePreviewBody) are asserted through static markup, so the
 * colouring hooks the stylesheet targets cannot quietly disappear. Static
 * rendering reads the store's initial state, so the translated strings below
 * are the default (Chinese) locale's.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	ChangeSteps,
	DiffView,
	FileConflictBanner,
	FileEditor,
	FilePreviewBody,
} from "../src/renderer/src/features/viewer/components/MainViewer";
import { isWorkspaceAgentActive, reconcileDiskUpdate } from "../src/renderer/src/features/viewer/lib/file-sync";
import {
	buildSplitRows,
	canCompareSides,
	classifyDiffLine,
	createUnifiedDiff,
	diffSides,
	parseHunkHeader,
	parseUnifiedDiff,
} from "../src/renderer/src/shared/lib/diff";
import { formatFileSize } from "../src/renderer/src/shared/lib/file-size";
import { detectLineEnding, toLineFeeds, withLineEnding } from "../src/renderer/src/shared/lib/line-ending";
import type { GitChange } from "../src/shared/protocol/types";

describe("classifyDiffLine", () => {
	it("splits by the leading character and keeps hunk headers whole", () => {
		expect(classifyDiffLine("+added")).toEqual({ kind: "add", text: "added" });
		expect(classifyDiffLine("-removed")).toEqual({ kind: "del", text: "removed" });
		expect(classifyDiffLine(" kept")).toEqual({ kind: "context", text: "kept" });
		expect(classifyDiffLine("@@ -1,3 +1,4 @@")).toEqual({ kind: "hunk", text: "@@ -1,3 +1,4 @@" });
		expect(classifyDiffLine("+++ b/file.ts")).toEqual({ kind: "meta", text: "+++ b/file.ts" });
		// Inside a hunk the sign is content, even when it looks like a file header.
		expect(classifyDiffLine("--- a comment", true)).toEqual({ kind: "del", text: "-- a comment" });
		expect(classifyDiffLine("+++ another", true)).toEqual({ kind: "add", text: "++ another" });
		expect(classifyDiffLine("\\ No newline at end of file")).toEqual({
			kind: "meta",
			text: "\\ No newline at end of file",
		});
	});
});

const SAMPLE_DIFF = [
	"diff --git a/a.txt b/a.txt",
	"index 1111111..2222222 100644",
	"--- a/a.txt",
	"+++ b/a.txt",
	"@@ -1,3 +1,3 @@",
	" one",
	"-two",
	"+TWO",
	" three",
].join("\n");

describe("parseUnifiedDiff", () => {
	it("counts only the lines inside hunks", () => {
		const parsed = parseUnifiedDiff(SAMPLE_DIFF);
		expect(parsed.additions).toBe(1);
		expect(parsed.deletions).toBe(1);
		expect(parsed.binary).toBe(false);
		// File headers and the hunk line are present but classified as meta.
		expect(parsed.lines[0]?.kind).toBe("meta");
		expect(parsed.lines.filter((line) => line.kind === "hunk")).toHaveLength(1);
	});

	it("does not mistake hunk content that starts with -- or ++ for a file header", () => {
		const parsed = parseUnifiedDiff(
			["diff --git a/a.txt b/a.txt", "--- a/a.txt", "+++ b/a.txt", "@@ -1,1 +1,1 @@", "--- old", "+++ new"].join("\n"),
		);
		expect(parsed.additions).toBe(1);
		expect(parsed.deletions).toBe(1);
		expect(parsed.lines.at(-2)).toMatchObject({ kind: "del", text: "-- old" });
		expect(parsed.lines.at(-1)).toMatchObject({ kind: "add", text: "++ new" });
	});

	it("recognizes the binary marker as no textual diff", () => {
		const parsed = parseUnifiedDiff(
			[
				"diff --git a/img.png b/img.png",
				"index 1111111..2222222 100644",
				"Binary files a/img.png and b/img.png differ",
			].join("\n"),
		);
		expect(parsed.binary).toBe(true);
		expect(parsed.additions).toBe(0);
	});
});

describe("parseHunkHeader", () => {
	it("reads both ranges and defaults an omitted count to one line", () => {
		expect(parseHunkHeader("@@ -12,3 +14,4 @@ fn main")).toEqual({
			oldStart: 12,
			oldCount: 3,
			newStart: 14,
			newCount: 4,
		});
		expect(parseHunkHeader("@@ -7 +9 @@")).toEqual({ oldStart: 7, oldCount: 1, newStart: 9, newCount: 1 });
		expect(parseHunkHeader("+++ b/file.ts")).toBeNull();
	});
});

describe("parseUnifiedDiff line numbers", () => {
	it("numbers each side from the hunk header", () => {
		const lines = parseUnifiedDiff(SAMPLE_DIFF).lines;
		expect(lines.find((line) => line.text === "one")).toMatchObject({ oldLine: 1, newLine: 1 });
		const removed = lines.find((line) => line.text === "two");
		expect(removed?.oldLine).toBe(2);
		expect(removed?.newLine).toBeUndefined();
		const added = lines.find((line) => line.text === "TWO");
		expect(added?.newLine).toBe(2);
		expect(added?.oldLine).toBeUndefined();
	});
});

describe("buildSplitRows", () => {
	it("aligns a run of deletions with the additions that replaced it", () => {
		const rows = buildSplitRows(parseUnifiedDiff(SAMPLE_DIFF).lines);
		expect(rows.map((row) => row.kind)).toEqual(["hunk", "change", "change", "change"]);
		expect(rows[1]).toEqual({
			kind: "change",
			left: { kind: "context", text: "one", line: 1 },
			right: { kind: "context", text: "one", line: 1 },
		});
		expect(rows[2]?.left).toEqual({ kind: "del", text: "two", line: 2 });
		expect(rows[2]?.right).toEqual({ kind: "add", text: "TWO", line: 2 });
	});

	it("leaves the other side empty when a run has no counterpart", () => {
		const rows = buildSplitRows(parseUnifiedDiff(["@@ -0,0 +1,2 @@", "+one", "+two"].join("\n")).lines);
		expect(rows[1]).toEqual({ kind: "change", right: { kind: "add", text: "one", line: 1 } });
		expect(rows[1]?.left).toBeUndefined();
		expect(rows[2]?.right).toEqual({ kind: "add", text: "two", line: 2 });
	});
});

describe("diffSides", () => {
	it("keeps only a side that has a change of its own", () => {
		expect(diffSides(2, 0)).toBe("after");
		expect(diffSides(0, 2)).toBe("before");
		expect(diffSides(1, 1)).toBe("both");
		// Context alone is no change on either side, so neither window is dropped.
		expect(diffSides(0, 0)).toBe("both");
	});
});

describe("canCompareSides", () => {
	it("only offers two windows when both sides of the file exist", () => {
		expect(canCompareSides("modified")).toBe(true);
		expect(canCompareSides("renamed")).toBe(true);
		expect(canCompareSides("conflicted")).toBe(true);
		for (const status of ["added", "untracked", "deleted"] as const) {
			expect(canCompareSides(status)).toBe(false);
		}
	});
});

describe("formatFileSize", () => {
	it("formats bytes plainly and larger units with one decimal", () => {
		expect(formatFileSize(0)).toBe("0 B");
		expect(formatFileSize(512)).toBe("512 B");
		expect(formatFileSize(1024)).toBe("1.0 KB");
		expect(formatFileSize(1536)).toBe("1.5 KB");
		expect(formatFileSize(1.5 * 1024 * 1024)).toBe("1.5 MB");
		expect(formatFileSize(100 * 1024 * 1024)).toBe("100 MB");
		expect(formatFileSize(Number.NaN)).toBe("?");
	});
});

function renderDiff(diff: string, truncated = false): string {
	return renderToStaticMarkup(createElement(DiffView, { diff: { path: "a.txt", diff, truncated } }));
}

describe("DiffView", () => {
	it("renders tinted lines, a sign column and the +/- totals", () => {
		const html = renderDiff(SAMPLE_DIFF);

		expect(html).toContain('data-kind="add"');
		expect(html).toContain('data-kind="del"');
		expect(html).toContain('data-kind="hunk"');
	});

	it("renders the totals it parsed, not a hardcoded pair", () => {
		const html = renderDiff(SAMPLE_DIFF);
		expect(html).toContain(">+1</span>");
		expect(html).toContain(">−1</span>");
	});

	it("hides the totals when the caller already prints them", () => {
		const html = renderToStaticMarkup(
			createElement(DiffView, { diff: { path: "a.txt", diff: SAMPLE_DIFF, truncated: false }, showStats: false }),
		);
		expect(html).toContain("diff-view");
		expect(html).not.toContain("diff-stats");
	});

	it("prints the old and new line number of every hunk line", () => {
		const html = renderDiff(SAMPLE_DIFF);
		// The deleted "two" sits on old line 2 and has no new-side number.
		expect(html).toContain('<span class="diff-lineno">2</span><span class="diff-lineno"></span>');
	});

	it("renders both windows in a single grid for the dual layout", () => {
		const html = renderToStaticMarkup(
			createElement(DiffView, { diff: { path: "a.txt", diff: SAMPLE_DIFF, truncated: false }, mode: "split" }),
		);
		expect(html).toContain('class="diff-view" data-mode="split"');
		expect(html).toContain('class="diff-split"');
		expect(html).toContain("修改前");
		expect(html).toContain("修改后");
		expect(html).toContain('data-side="left"');
		expect(html).toContain('data-side="right"');
		expect(html).toContain('data-kind="del"');
		expect(html).toContain('data-kind="add"');
		expect(html).toContain('data-kind="hunk"');
	});

	it("drops the window that has no change of its own", () => {
		// An edit that only inserts lines leaves the old side with nothing but
		// repeated context, so the view keeps the layout but not the blank half.
		const inserted = ["--- a/a.txt", "+++ b/a.txt", "@@ -1,2 +1,3 @@", " one", "+two", " three"].join("\n");
		const added = renderToStaticMarkup(
			createElement(DiffView, { diff: { path: "a.txt", diff: inserted, truncated: false }, mode: "split" }),
		);
		expect(added).toContain('data-sides="after"');
		expect(added).toContain("修改后");
		expect(added).not.toContain("修改前");
		expect(added).not.toContain('data-side="left"');
		expect(added).toContain('data-side="right"');

		// The mirror image: a deletion-only change keeps the old file alone.
		const deleted = ["--- a/a.txt", "+++ b/a.txt", "@@ -1,3 +1,2 @@", " one", "-two", " three"].join("\n");
		const html = renderToStaticMarkup(
			createElement(DiffView, { diff: { path: "a.txt", diff: deleted, truncated: false }, mode: "split" }),
		);
		expect(html).toContain('data-sides="before"');
		expect(html).toContain("修改前");
		expect(html).not.toContain("修改后");
		expect(html).not.toContain('data-side="right"');
	});

	it("keeps both windows when the change has lines on each side", () => {
		const html = renderToStaticMarkup(
			createElement(DiffView, { diff: { path: "a.txt", diff: SAMPLE_DIFF, truncated: false }, mode: "split" }),
		);
		expect(html).toContain('data-sides="both"');
	});

	it("marks a truncated diff", () => {
		expect(renderDiff(SAMPLE_DIFF, true)).toContain("差异内容已截断");
	});

	it("says there are no differences for an empty diff", () => {
		expect(renderDiff("")).toContain("没有差异");
	});

	it("reports a binary change instead of an empty box", () => {
		const html = renderDiff("Binary files a/img.png and b/img.png differ");
		expect(html).toContain("二进制文件");
		expect(html).not.toContain("diff-line");
	});
});

describe("ChangeSteps", () => {
	const change = (path: string): GitChange => ({ path, staged: false, unstaged: true, status: "modified" });
	// Tree order: the src directory before README.md, a.ts before b.ts.
	const order = [change("src/a.ts"), change("src/b.ts"), change("README.md")];

	const render = (currentPath: string) =>
		renderToStaticMarkup(createElement(ChangeSteps, { order, currentPath, onOpen: () => undefined }));

	it("offers a step to each neighbouring change and the position in the list", () => {
		const html = render("src/b.ts");

		expect(html).toContain("2/3");
		expect(html).toContain("上一个变更文件");
		expect(html).toContain("下一个变更文件");
		expect(html).not.toContain('disabled=""');
	});

	it("disables the step that would leave the list", () => {
		const html = render("src/a.ts");
		expect(html).toMatch(/aria-label="上一个变更文件"[^>]*disabled=""/);

		const last = render("README.md");
		expect(last).toMatch(/aria-label="下一个变更文件"[^>]*disabled=""/);
	});

	it("stays out of the header when the change is gone from the list", () => {
		const html = render("gone.ts");
		expect(html).toBe("");
	});

	it("stays out of the header for a lone change, where neither step would go", () => {
		const html = renderToStaticMarkup(
			createElement(ChangeSteps, { order: [change("only.ts")], currentPath: "only.ts", onOpen: () => undefined }),
		);
		expect(html).toBe("");
	});
});

describe("FileEditor", () => {
	const render = (content: string, error?: string) =>
		renderToStaticMarkup(
			createElement(FileEditor, {
				content,
				onChange: () => undefined,
				...(error ? { error } : {}),
			}),
		);

	it("puts the file's text in one editor that fills the pane", () => {
		const html = render("const a = 1;\nconst b = 2;");

		expect(html).toContain('<textarea class="viewer-editor"');
		expect(html).toContain("const a = 1;");
		// The label is what a screen reader announces in place of the filename.
		expect(html).toContain('aria-label="文件内容"');
	});

	it("escapes a draft that contains markup", () => {
		const html = render("<script>alert(1)</script>");

		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;");
	});

	it("shows why a save failed above the still-open draft", () => {
		const html = render("x", "无法保存：file is too large to save");

		expect(html).toContain('data-error="true"');
		expect(html).toContain("file is too large to save");
	});
});

describe("line endings", () => {
	it("detects the ending the file already uses", () => {
		expect(detectLineEnding("a\r\nb\r\n")).toBe("\r\n");
		expect(detectLineEnding("a\nb\n")).toBe("\n");
		expect(detectLineEnding("")).toBe("\n");
	});

	it("normalizes mixed text for the textarea, which only speaks LF", () => {
		expect(toLineFeeds("a\r\nb\rc\n")).toBe("a\nb\nc\n");
	});

	it("gives the file back its own ending on save", () => {
		expect(withLineEnding("a\nb\n", "\r\n")).toBe("a\r\nb\r\n");
		expect(withLineEnding("a\nb\n", "\n")).toBe("a\nb\n");
	});
});

describe("FilePreviewBody", () => {
	it("renders highlighted text through the shared grammars", () => {
		const html = renderToStaticMarkup(
			createElement(FilePreviewBody, {
				preview: {
					kind: "text",
					path: "/w/src/index.ts",
					content: "const a = 1;",
					language: "typescript",
					size: 12,
					truncated: false,
				},
			}),
		);
		// The `hljs` hook is what the palette rules target; keywords are wrapped.
		expect(html).toContain("hljs");
		expect(html).toContain("hljs-keyword");
	});

	it("escapes markup in plain previews", () => {
		const html = renderToStaticMarkup(
			createElement(FilePreviewBody, {
				preview: {
					kind: "text",
					path: "/w/notes.txt",
					content: "<script>alert(1)</script>",
					size: 26,
					truncated: false,
				},
			}),
		);
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;");
	});

	it("shows the truncation bound for a cut-off file", () => {
		const html = renderToStaticMarkup(
			createElement(FilePreviewBody, {
				preview: {
					kind: "text",
					path: "/w/big.log",
					content: "a",
					language: undefined,
					size: 512 * 1024 + 9,
					truncated: true,
				},
			}),
		);
		expect(html).toContain("仅显示前 512 KB");
	});

	it("renders images from the data URL the main process built", () => {
		const html = renderToStaticMarkup(
			createElement(FilePreviewBody, {
				preview: { kind: "image", path: "/w/logo.png", dataUrl: "data:image/png;base64,QUJD", size: 3 },
			}),
		);
		expect(html).toContain('src="data:image/png;base64,QUJD"');
	});

	it("explains binary and oversized files instead of a blank pane", () => {
		const binary = renderToStaticMarkup(
			createElement(FilePreviewBody, { preview: { kind: "binary", path: "/w/dump.bin", size: 10 } }),
		);
		expect(binary).toContain("二进制文件");

		const tooLarge = renderToStaticMarkup(
			createElement(FilePreviewBody, { preview: { kind: "too-large", path: "/w/huge.png", size: 20 * 1024 * 1024 } }),
		);
		expect(tooLarge).toContain("文件超过 20.0 MB");
	});
});

describe("createUnifiedDiff", () => {
	it("returns empty string for identical text and unified hunks for changes", () => {
		expect(createUnifiedDiff("a\nb\n", "a\r\nb\r\n", "x.ts")).toBe("");
		const diff = createUnifiedDiff("one\ntwo\nthree\n", "one\nTWO\nthree\n", "x.ts");
		expect(diff).toContain("--- disk/x.ts");
		expect(diff).toContain("+++ draft/x.ts");
		expect(diff).toContain("-two");
		expect(diff).toContain("+TWO");
		const parsed = parseUnifiedDiff(diff);
		expect(parsed.additions).toBe(1);
		expect(parsed.deletions).toBe(1);
	});

	it("handles large files via prefix/suffix trim fallback", () => {
		const before = Array.from({ length: 700 }, (_, i) => `line-${i}`).join("\n");
		const after = before.replace("line-350", "CHANGED-350");
		const diff = createUnifiedDiff(before, after, "big.txt");
		expect(diff).toContain("-line-350");
		expect(diff).toContain("+CHANGED-350");
	});
});

describe("file sync reducer and conflict banner", () => {
	const v1 = { kind: "text" as const, path: "/w/a.ts", content: "v1", size: 2, truncated: false, rev: "aaa" };
	const v2 = { kind: "text" as const, path: "/w/a.ts", content: "v2", size: 2, truncated: false, rev: "bbb" };
	const bin = { kind: "binary" as const, path: "/w/a.ts", size: 4 };

	it("reconciles every viewer and editor state without clobbering dirty drafts", () => {
		expect(
			reconcileDiskUpdate({ editing: false, dirty: false, currentPreview: v1, diskPreview: v1, hasConflict: false }),
		).toEqual({ action: "noop" });
		expect(
			reconcileDiskUpdate({ editing: true, dirty: true, currentPreview: v1, diskPreview: v1, hasConflict: true }),
		).toEqual({ action: "clearConflict" });
		expect(
			reconcileDiskUpdate({ editing: false, dirty: false, currentPreview: v1, diskPreview: v2, hasConflict: false }),
		).toEqual({ action: "updatePreview", preview: v2 });
		expect(
			reconcileDiskUpdate({ editing: true, dirty: false, currentPreview: v1, diskPreview: v2, hasConflict: false }),
		).toEqual({ action: "syncCleanEditor", preview: v2 });
		expect(
			reconcileDiskUpdate({ editing: true, dirty: false, currentPreview: v1, diskPreview: bin, hasConflict: false }),
		).toEqual({ action: "exitCleanEditor", preview: bin });
		expect(
			reconcileDiskUpdate({ editing: true, dirty: true, currentPreview: v1, diskPreview: v2, hasConflict: false }),
		).toEqual({ action: "markConflict", change: { kind: "modified", current: v2 } });
	});

	it("detects active agents in the current workspace", () => {
		expect(isWorkspaceAgentActive({ session: null, sessions: [], runningSessions: {} })).toBe(false);
		expect(
			isWorkspaceAgentActive({
				session: {
					sessionId: "s",
					thinkingLevel: "off",
					isStreaming: true,
					isCompacting: false,
					autoCompactionEnabled: true,
					messageCount: 0,
					pendingMessageCount: 0,
				},
				sessions: [],
				runningSessions: {},
			}),
		).toBe(true);
		expect(
			isWorkspaceAgentActive({
				session: null,
				sessions: [
					{ path: "/bg.jsonl", id: "bg", cwd: "/w", messageCount: 1, modified: "", created: "", firstMessage: "" },
				],
				runningSessions: { "/bg.jsonl": true },
			}),
		).toBe(true);
	});

	it("renders FileConflictBanner states and FileEditor readOnly", () => {
		const noop = () => undefined;
		const warn = renderToStaticMarkup(
			createElement(FileConflictBanner, {
				externalChange: null,
				editing: true,
				agentActive: true,
				comparing: false,
				saving: false,
				onToggleCompare: noop,
				onReloadDisk: noop,
				onForceSave: noop,
			}),
		);
		expect(warn).toContain('data-tone="warning"');
		expect(warn).toContain("Agent 正在当前工作区运行");

		const modified = renderToStaticMarkup(
			createElement(FileConflictBanner, {
				externalChange: { kind: "modified", current: v2 },
				editing: true,
				agentActive: false,
				comparing: false,
				saving: false,
				onToggleCompare: noop,
				onReloadDisk: noop,
				onForceSave: noop,
			}),
		);
		expect(modified).toContain('data-tone="danger"');
		expect(modified).toContain("对比差异");
		expect(modified).toContain("采用磁盘版本");
		expect(modified).toContain("覆盖保存");

		const deleted = renderToStaticMarkup(
			createElement(FileConflictBanner, {
				externalChange: { kind: "deleted" },
				editing: true,
				agentActive: false,
				comparing: false,
				saving: false,
				onToggleCompare: noop,
				onReloadDisk: noop,
				onForceSave: noop,
			}),
		);
		expect(deleted).toContain("重新创建并保存");
		expect(deleted).not.toContain("采用磁盘版本");

		const ro = renderToStaticMarkup(createElement(FileEditor, { content: "x", readOnly: true, onChange: noop }));
		expect(ro).toContain('readOnly=""');
	});
});
