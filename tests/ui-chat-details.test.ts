/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { rule } from "./helpers/layout";

describe("native pi affordances", () => {
	it("lets one queued message be removed without dropping the rest", () => {
		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
			"utf8",
		);
		expect(composer).toContain('className="queue-action queue-remove"');
		expect(composer).toContain('kind="steering"');
		expect(composer).toContain('kind="followUp"');
	});

	it("keeps the actions of a queued message reachable next to its text", () => {
		// The chip clips its text, so the buttons and the text need separate roles:
		// the text shrinks and ellipses, the buttons keep their size. Without this a
		// long prompt pushed both actions out of the chip and a queued message looked
		// like it could no longer be edited or removed.
		const badge = rule(".queue-badge");
		expect(badge).toContain("overflow: hidden");
		expect(badge).toContain("display: inline-flex");
		const text = rule(".queue-badge-text");
		expect(text).toContain("min-width: 0");
		expect(text).toContain("text-overflow: ellipsis");
		expect(rule(".queue-action")).toContain("flex: none");
	});

	it("keeps the two queue actions in one tight pair", () => {
		// They are one small control, not two independent buttons: the pair is a
		// group the chip spaces as a whole, and the buttons inside it sit a pixel
		// apart instead of taking the chip's own gap each.
		const group = rule(".queue-badge-actions");
		expect(group).toContain("flex: none");
		expect(group).toMatch(/gap:\s*1px/);
		expect(rule(".queue-badge")).toMatch(/gap:\s*4px/);
		// A short hairline marks the pair as actions; drawn as a border it took the
		// chip's full inner height and read as a box closed against the outline.
		expect(rule(".queue-badge-actions::before")).toMatch(/height:\s*10px/);
		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
			"utf8",
		);
		expect(composer).toContain('className="queue-badge-actions"');
	});

	it("offers editing a queued message back into the composer", () => {
		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
			"utf8",
		);
		// The pencil is its own affordance beside the removal cross.
		expect(composer).toContain('className="queue-action"');
		expect(composer).toContain('t("composer.editQueued")');
		const chat = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/state.ts", import.meta.url)),
			"utf8",
		);
		// Editing means leaving pi's queue first, or the prompt is delivered mid-edit.
		expect(chat).toContain('new CustomEvent("pi:set-editor-text", { detail: { text, images: images ?? [] } })');
		// pi only clears the whole queue, so the kept messages are put back.
		expect(chat).toContain("await takeQueuedMessage(api, kind, index)");
	});

	it("sending during a run steers directly without a separate steer button", () => {
		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
			"utf8",
		);
		expect(composer).not.toContain('submit("followUp")');
		expect(composer).not.toContain('submit("steer")');
		expect(composer).not.toContain("composer.steer");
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
		expect(rule(".message:hover .message-action:not(:disabled)")).toMatch(/opacity:\s*1/);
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
