/**
 * Collapsed tool-output previews.
 *
 * Aligned with pi's TUI: a collapsed tool block still shows the call summary and
 * a bounded slice of the result (shell output keeps the tail, file listings the
 * head) plus how many lines are hidden.
 */
import { describe, expect, it } from "vitest";

import {
	DEFAULT_PREVIEW_LINES,
	previewConfigFor,
	previewToolOutput,
} from "../src/renderer/src/features/chat/lib/tool-preview";

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

describe("previewConfigFor", () => {
	it("uses pi's per-tool preview sizes", () => {
		expect(previewConfigFor("bash")).toEqual({ lines: 5, keep: "tail" });
		expect(previewConfigFor("grep")).toEqual({ lines: 15, keep: "head" });
		expect(previewConfigFor("ls")).toEqual({ lines: 20, keep: "head" });
		expect(previewConfigFor("find")).toEqual({ lines: 20, keep: "head" });
	});

	it("falls back to ten leading lines for unknown tools", () => {
		expect(previewConfigFor("custom_tool")).toEqual({ lines: DEFAULT_PREVIEW_LINES, keep: "head" });
	});

	it("is case-insensitive", () => {
		expect(previewConfigFor("Bash")).toEqual({ lines: 5, keep: "tail" });
	});
});

describe("previewToolOutput", () => {
	it("returns nothing for empty output", () => {
		expect(previewToolOutput("bash", "")).toBeUndefined();
		expect(previewToolOutput("bash", "\n\n")).toBeUndefined();
	});

	it("shows the whole result when it fits", () => {
		const preview = previewToolOutput("read", numbered(3));
		expect(preview).toEqual({ text: numbered(3), hiddenLines: 0, position: "after" });
	});

	it("keeps the tail of shell output", () => {
		const preview = previewToolOutput("bash", numbered(12));
		expect(preview?.hiddenLines).toBe(7);
		expect(preview?.position).toBe("before");
		expect(preview?.text.split("\n")[0]).toBe("line 8");
		expect(preview?.text.split("\n").at(-1)).toBe("line 12");
	});

	it("keeps the head of file listings", () => {
		const preview = previewToolOutput("ls", numbered(30));
		expect(preview?.hiddenLines).toBe(10);
		expect(preview?.position).toBe("after");
		expect(preview?.text.split("\n")[0]).toBe("line 1");
		expect(preview?.text.split("\n").at(-1)).toBe("line 20");
	});

	it("drops the preview truncation when expanded", () => {
		const preview = previewToolOutput("bash", numbered(12), true);
		expect(preview?.hiddenLines).toBe(0);
		expect(preview?.text).toBe(numbered(12));
	});
});
