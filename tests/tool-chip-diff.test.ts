import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToolChip } from "../src/renderer/src/features/chat/components/Markdown";

/**
 * pi's edit tool reports success as one plain sentence and carries the real
 * content in `details.patch`. The chip must show the patch itself — reusing the
 * workspace diff view — instead of that sentence, and fold it away with the
 * rest of the history.
 */
describe("ToolChip diffs", () => {
	const patch = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old line\n+new line\n";

	it("renders the edit patch for the active call instead of the plain output", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "edit",
				args: { path: "/w/src/a.ts" },
				status: "success",
				output: "Successfully replaced 1 block(s) in /w/src/a.ts.",
				details: { patch },
				latest: true,
			}),
		);
		expect(html).toContain('class="tool-diff"');
		expect(html).toContain("diff-view");
		expect(html).toContain("new line");
		// The sentence is not the content; the diff is.
		expect(html).not.toContain("Successfully replaced");
	});

	it("omits file counts, line totals and edit arguments", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "edit",
				args: { path: "/w/src/a.ts", oldText: "ARG_ONLY_IN_ARGS" },
				status: "success",
				output: "Successfully replaced 1 block(s) in /w/src/a.ts.",
				details: { patch },
				latest: true,
			}),
		);
		// The file is already named in the heading, so the body opens straight on
		// the change instead of repeating the call's arguments above it.
		expect(html).not.toContain("tool-file-count");
		expect(html.split("</button>")[0]).not.toContain("+1");
		expect(html).not.toContain("−1");
		expect(html).not.toContain("ARG_ONLY_IN_ARGS");
		// The expanded diff should not add a line tally either.
		expect(html).not.toContain("diff-stats");
		// The patch fills the body instead of sitting in an inner padded box.
		expect(html).toContain("tool-chip-body tool-chip-preview tool-chip-diff");
	});

	it("keeps the bash command in the heading and the result in the body", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "bash",
				args: { command: "printf hello" },
				status: "success",
				output: "hello",
				latest: true,
			}),
		);
		// The command already fills the heading; the body must not print a JSON copy
		// of the call that would push the output out of view.
		expect(html).toContain("printf hello");
		expect(html).not.toContain('"command"');
		expect(html).toContain("hello");
	});

	it("keeps a long command on one line but exposes the full text", () => {
		const command = `echo ${"a".repeat(200)}`;
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "bash",
				args: { command },
				status: "running",
				output: "",
			}),
		);
		// The heading keeps its one-line summary; hovering reads the whole command
		// from the tooltip, and opening the chip prints it again in the body.
		expect(html).toContain(`title="${command}"`);
		expect(html).toContain(`>${command.slice(0, 160)}…</span>`);
	});

	it("drops the argument JSON for tools whose heading carries it", () => {
		const read = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "read",
				args: { path: "/w/a.ts", offset: 10, limit: 20 },
				status: "success",
				output: "file content",
				latest: true,
			}),
		);
		// The heading already shows the path; the JSON only repeated it.
		expect(read).toContain("/w/a.ts");
		expect(read).not.toContain('"path"');
		expect(read).toContain("file content");

		const searched = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "tool_search",
				args: { query: "news" },
				status: "success",
				output: "Loaded 2 tools.",
				latest: true,
			}),
		);
		expect(searched).toContain("Loaded 2 tools.");
		expect(searched).not.toContain('"query"');
	});

	it("shows grep's pattern and ls's path without their argument JSON", () => {
		const grep = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "grep",
				args: { pattern: "TODO", path: ".", ignoreCase: true },
				status: "success",
				output: "src/a.ts:1:TODO",
				latest: true,
			}),
		);
		// The pattern is the useful part of a grep call, so the heading shows it,
		// and the body goes straight to the matches.
		expect(grep).toContain("TODO");
		expect(grep).not.toContain('"pattern"');
		expect(grep).not.toContain('"ignoreCase"');
		expect(grep).toContain("src/a.ts:1:TODO");

		const ls = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "ls",
				args: { path: "/w/src" },
				status: "success",
				output: "a.ts\nb.ts",
				latest: true,
			}),
		);
		expect(ls).toContain("/w/src");
		expect(ls).not.toContain('"path"');
		expect(ls).toContain("a.ts");
	});

	it("shows the written content instead of write's arguments and success sentence", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "write",
				args: { path: "/tmp/demo.txt", content: "hello written" },
				status: "success",
				output: "Successfully wrote 12 bytes to /tmp/demo.txt",
				latest: true,
			}),
		);
		// Success is in the header; the body is the file the tool wrote.
		expect(html).toContain("hello written");
		expect(html).not.toContain("Successfully wrote");
		expect(html).not.toContain('"content"');
	});

	it("folds the diff away with the rest of the history", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "edit",
				args: { path: "/w/src/a.ts" },
				status: "success",
				output: "Successfully replaced 1 block(s) in /w/src/a.ts.",
				details: { patch },
			}),
		);
		expect(html).not.toContain('class="tool-diff"');
	});

	it("keeps showing the output for tools without a patch", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "bash",
				args: { command: "echo hi" },
				status: "success",
				output: "hi",
				latest: true,
			}),
		);
		expect(html).not.toContain('class="tool-diff"');
		expect(html).toContain("hi");
	});
});
