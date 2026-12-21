import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToolChip } from "../src/renderer/src/features/chat/components/Markdown";

/**
 * The transcript used to drop image blocks from tool results, so `read` on a
 * picture showed only its text. The chip must render the picture itself: the
 * images are the active call's result, so they take the place of the text
 * preview, and they fold away with the rest of the history.
 */
describe("ToolChip images", () => {
	const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };

	it("renders image results as data URLs for the active call", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "read",
				args: { path: "/tmp/photo.png" },
				status: "success",
				output: "Read image file [image/png]",
				images: [image],
				latest: true,
			}),
		);
		expect(html).toContain('class="zoomable-image tool-image"');
		expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
	});

	it("folds the image away with the rest of the history", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, {
				name: "read",
				args: { path: "/tmp/photo.png" },
				status: "success",
				output: "Read image file [image/png]",
				images: [image],
			}),
		);
		expect(html).not.toContain("tool-images");
	});

	it("renders nothing extra without images", () => {
		const html = renderToStaticMarkup(
			createElement(ToolChip, { name: "bash", args: { command: "ls" }, status: "success", output: "a.txt" }),
		);
		expect(html).not.toContain("tool-images");
	});
});
