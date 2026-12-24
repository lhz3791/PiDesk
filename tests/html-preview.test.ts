import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StreamingMarkdown } from "../src/renderer/src/features/chat/components/Markdown";
import { TranscriptCwdContext, TranscriptItemView } from "../src/renderer/src/features/chat/components/Transcript";
import type { TranscriptItemKind } from "../src/renderer/src/features/chat/lib/transcript";
import { FilePreviewBody } from "../src/renderer/src/features/viewer/components/FilePane";

function message(kind: TranscriptItemKind, text: string) {
	return renderToStaticMarkup(
		createElement(
			TranscriptCwdContext.Provider,
			{ value: "/work" },
			createElement(TranscriptItemView, { item: { kind, text, timestamp: 0, id: "row" } }),
		),
	);
}

describe("HTML previews in assistant replies", () => {
	it("opens a new window only for workspace HTML links in assistant messages", () => {
		const text = "[page](./site/index.HTML?v=1#intro) [other](file:///work/other.htm)";
		const html = message("assistant", text);
		expect(html.match(/target="_blank"/g)).toHaveLength(2);
		expect(html).toContain('href="file:///work/site/index.HTML"');
		expect(html).not.toContain("<iframe");
		for (const kind of ["user", "system", "custom", "bash"] as const) {
			expect(message(kind, text)).not.toContain('target="_blank"');
		}
		const live = renderToStaticMarkup(
			createElement(TranscriptCwdContext.Provider, { value: "/work" }, createElement(StreamingMarkdown, { text })),
		);
		expect(live).toContain('target="_blank"');
	});

	it("keeps external, invalid, directory and non-page links out of the preview", () => {
		for (const path of [
			"https://example.org/page.html",
			"file:///other/page.htm",
			"sandbox:/mnt/data/page.html",
			"../page.html",
			"folder.html/",
			"main.xml",
			"file.html.md",
		]) {
			expect(message("assistant", `[link](${path})`), path).not.toContain('target="_blank"');
		}
	});

	it("keeps code examples and the ordinary file viewer in source mode", () => {
		const content = "<h1>Example</h1>";
		const file = renderToStaticMarkup(
			createElement(FilePreviewBody, {
				preview: {
					kind: "text",
					path: "/work/a.html",
					size: content.length,
					language: "xml",
					content,
					truncated: false,
				},
			}),
		);
		for (const html of [file, message("assistant", "```html\n" + content + "\n```")]) {
			expect(html).toContain("<pre");
			expect(html).not.toContain("<iframe");
			expect(html).not.toContain(content);
		}
	});
});
