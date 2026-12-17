/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { rule } from "./helpers/layout";

describe("native pi affordances", () => {
	it("sending during a run steers directly without a separate steer button or queue badges", () => {
		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
			"utf8",
		);
		expect(composer).not.toContain('submit("followUp")');
		expect(composer).not.toContain('submit("steer")');
		expect(composer).not.toContain("composer.steer");
		expect(composer).not.toContain("queue-badges");
		expect(composer).not.toContain("QueuedBadge");
		expect(composer).toContain('aria-label={t("composer.send")}');
		const chat = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/state.ts", import.meta.url)),
			"utf8",
		);
		expect(chat).toContain("return get().steerRun(text, images)");
		expect(chat).toContain("window.pi.steer(trimmed, images)");
	});

	it("keeps the fork action on user bubbles hover-only and positioned beside the bubble", () => {
		expect(rule(".message-row")).toMatch(/justify-content:\s*flex-end/);
		const action = rule(".message-action");
		expect(action).toMatch(/opacity:\s*0/);
		expect(rule(".message:hover .message-action")).toMatch(/opacity:\s*1/);
		expect(rule(".message-action:hover")).toMatch(/border-color:\s*var\(--border-strong\)/);
	});

	it("shows the newest edit's whole diff and bounds older ones", () => {
		// The active edit is the change under review, so it must not stop at a
		// sliver; only history reopened by hand keeps the scroll box.
		expect(rule('.tool-chip[data-latest="true"] .tool-diff')).toMatch(/max-height:\s*none/);
		expect(rule(".tool-diff")).toMatch(/max-height:\s*340px/);
		// The diff is the body, not a second padded box inside it.
		expect(rule(".tool-chip-body.tool-chip-diff")).toMatch(/padding:\s*0/);
		expect(rule(".tool-diff")).not.toMatch(/border:/);
	});

	it("keeps the MCP server list and form inside their dialog", () => {
		// A long server list or form must scroll between the fixed header and footer
		// instead of stretching the dialog past the window edge.
		expect(rule(".mcp-dialog .dialog-body")).toMatch(/overflow-y:\s*auto/);
		expect(rule(".mcp-list")).toMatch(/min-height:\s*0/);
		expect(rule(".mcp-list")).toMatch(/overflow-y:\s*auto/);
		// The four exposure modes share one row so the form stays compact.
		expect(rule(".mcp-exposure")).toMatch(/grid-template-columns:\s*repeat\(4,/);
	});

	it("hands the viewer pane's height to the file editor", () => {
		// The textarea scrolls its own text, so it must be the flexible child of a
		// body that stops scrolling — otherwise the draft has no height to grow into.
		expect(rule('.viewer-body[data-editing="true"]')).toMatch(/overflow:\s*hidden/);
		const editor = rule(".viewer-editor");
		expect(editor).toMatch(/flex:\s*1 1 auto/);
		expect(editor).toMatch(/min-height:\s*0/);
		expect(editor).toMatch(/font-family:\s*var\(--mono\)/);
		expect(editor).toMatch(/white-space:\s*pre/);
	});
});
