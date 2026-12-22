import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Thinking, ToolChip } from "../src/renderer/src/features/chat/components/Markdown";

/**
 * Disclosure defaults for the transcript.
 *
 * Every reasoning block used to open itself and every tool header kept a result
 * preview, so a long session read as a wall of thoughts and command output. Now
 * only the newest reasoning block opens and only the newest tool call keeps its
 * bounded preview; older ones fold to their summary line and open on click.
 * Tool details always stay behind the header, so no chip grows past its preview.
 * Errors used to auto-expand as well, which dropped a wall of output into the
 * middle of the chat.
 */
function opened(html: string): boolean {
	return /<details[^>]*\sopen/.test(html);
}

describe("transcript disclosure defaults", () => {
	it("opens the newest thinking block", () => {
		const html = renderToStaticMarkup(createElement(Thinking, { text: "reasoning", streaming: true, latest: true }));
		expect(opened(html)).toBe(true);
		expect(html).toContain("thinking-body");
	});

	it("folds older thinking blocks down to their summary", () => {
		const html = renderToStaticMarkup(createElement(Thinking, { text: "reasoning" }));
		expect(opened(html)).toBe(false);
		// The body is still in the DOM, only hidden: the summary is the summary.
		expect(html).toContain("thinking-body");
	});

	it("shows a bounded preview under the newest chip, not its full details", () => {
		const output = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "bash",
				args: { command: "npm test" },
				status: "success",
				output,
				latest: true,
			}),
		);
		expect(html).toContain("tool-chip-preview");
		expect(html).not.toContain("tool-arguments");
		expect(html).toContain("line 39");
		expect(html).not.toContain("line 0\n");
	});

	it("keeps the full command available when the tool title itself is truncated", () => {
		const name = "blender -b --factory-startup --python " + "long-file-name".repeat(20) + ".py";
		const html = renderToStaticMarkup(createElement(ToolChip, { name, args: {}, status: "error", output: "" }));
		expect(html).toContain(`class="tool-name" title="${name}"`);
		expect(html).toContain('class="tool-status" data-status="error"');
	});

	it("keeps older tool chips collapsed without a result preview", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "bash",
				args: { command: "ls" },
				status: "error",
				output: "command failed",
			}),
		);
		expect(html).toContain("tool-chip-header");
		expect(html).not.toContain("tool-arguments");
		expect(html).not.toContain("tool-chip-preview");
	});
});
