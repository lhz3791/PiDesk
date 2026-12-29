import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { NoticeToast } from "../src/renderer/src/features/notifications/components/Notices";

describe("notification previews", () => {
	it("explains the missing Node export even when stderr starts with the Windows path", () => {
		const notice = {
			id: "pi",
			level: "error" as const,
			message: "上游报错",
			detail:
				"file:///C:/Users/test/package-manager.js:2\nSyntaxError: The requested module 'node:fs' does not provide an export named 'globSync'\n    at ModuleJob._instantiate",
			timestamp: 0,
		};
		const html = renderToStaticMarkup(createElement(NoticeToast, { notice }));
		expect(html).toContain("Node.js LTS");
		expect(html).not.toContain("file:///");
		expect(html).not.toContain("上游报错");
	});

	it("shows the commit subject and offers the full body on demand", () => {
		const notice = {
			id: "commit",
			level: "success" as const,
			message: "Committed",
			detail: "Update the sidebar\r\n\r\nKeep the Git history visible.",
			timestamp: 0,
		};
		const html = renderToStaticMarkup(createElement(NoticeToast, { notice }));
		expect(html).toContain("Update the sidebar");
		expect(html).not.toContain("Keep the Git history visible.");
		expect(html).toContain('aria-expanded="false"');
	});

	it("leaves a short status with just the close action", () => {
		const notice = { id: "saved", level: "info" as const, message: "Saved", timestamp: 0 };
		const html = renderToStaticMarkup(createElement(NoticeToast, { notice }));
		expect(html).not.toContain("aria-expanded");
		expect(html).not.toContain("notice-detail");
		expect(html.match(/<button/g)).toHaveLength(1);
	});
});
