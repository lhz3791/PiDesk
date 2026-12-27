/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { css, rule } from "./helpers/layout";

describe("composer controls", () => {
	const composer = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
		"utf8",
	);
	const dialog = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/models/components/SessionConfigControl.tsx", import.meta.url)),
		"utf8",
	);

	it("passes slash text straight through to pi", () => {
		expect(composer).not.toContain("parseSlashCommand");
		expect(composer).not.toContain("slash-menu");
		expect(composer).not.toContain("<select");
	});

	it("puts model and thinking controls immediately before stop and send", () => {
		const submit = composer.slice(composer.indexOf('className="composer-submit"'));
		expect(submit).toMatch(
			/<SessionConfigControl kind="model" \/>\s*<div className="composer-inline-options">\s*\{activeHarness === "pi" \? <SessionConfigControl kind="thinking" \/> : null\}[\s\S]*?<HarnessOptionControl key=\{option\.id\} option=\{option\} \/>\s*\)\)\}\s*<\/div>\s*<SessionOptionsTray \/>\s*\{busy \?/,
		);
		expect(submit).toContain('className="stop-button"');
		expect(submit).toContain('className="send-button"');
		// The left side keeps only the attach button; stop belongs on the right
		// beside send, and there is no separate steer button.
		const beforeSubmit = composer.slice(
			composer.indexOf('className="composer-row"'),
			composer.indexOf('className="composer-submit"'),
		);
		expect(beforeSubmit).not.toContain('className="stop-button"');
		expect(composer).not.toContain("composer.steer");
		expect(rule(".composer-submit")).toContain("margin-left: auto");
		expect(rule(".composer-inline-options")).toContain("display: contents");
		expect(rule('.session-config-control[data-kind="tray"]')).toContain("display: none");
		expect(rule(".session-config-control > button span")).toContain("text-overflow: ellipsis");
	});

	it("lists the available thinking levels and marks the current choice", () => {
		expect(dialog).toContain('t("picker.searchLevels")');
		expect(dialog).toContain('role={favorites ? "group" : "listbox"}');
		expect(dialog).toContain("thinkingLevels.filter");
		expect(dialog).toContain("data-current={session.thinkingLevel === level}");
		expect(dialog).toContain("setThinkingLevel(level)");
		expect(dialog).not.toContain('type="range"');
	});

	it("hangs each picker off its own button instead of a modal", () => {
		expect(dialog).toContain("useDismissPopover");
		expect(dialog).not.toContain("DialogBackdrop");
		const popover = rule(".session-config-popover");
		expect(popover).toContain("position: absolute");
		expect(popover).toContain("right: 0");
		expect(popover).toMatch(/bottom:\s*calc\(100% \+ 8px\)/);
		expect(rule(".session-config-control")).toContain("position: relative");
	});

	it("shows the provider only as a group label, not in the option text", () => {
		expect(dialog).toContain("groupModelsByProvider");
		expect(dialog).toContain("picker-group-label");
		expect(dialog).not.toContain("{model.provider} · ");
	});

	it("shows just the model name, including in the button tooltip", () => {
		const rows = dialog.slice(dialog.indexOf("groups.map((group)"), dialog.indexOf("levels.map((level"));
		expect(rows).toContain('className="picker-option-label"');
		expect(rows).not.toContain("picker-option-meta");
		expect(rows).not.toContain('t("picker.current")');
		expect(rows).toContain("title={model.name || undefined}");
		expect(dialog).not.toContain("title={`${model.provider}/${model.id}`}");
		expect(dialog).toContain('kind === "model" ? label : t("composer.thinkingLevel")');
	});

	it("does not render the keyboard hint row", () => {
		expect(composer).not.toContain("Enter to send");
	});

	it("draws the running stop control on the right rail with a spinning SVG ring", () => {
		// The stop and send buttons share a 28px rail height. The SVG
		// ring spins via `session-spin` (GPU-composited transform) so it actually
		// animates in WebKitGTK too.
		expect(composer).toContain('className="stop-button"');
		expect(composer).toContain('className="stop-ring"');
		expect(composer).not.toContain('data-variant="danger"');
		expect(rule(".stop-button")).not.toContain("border-radius");
		expect(rule(".stop-button")).toMatch(/width:\s*28px/);
		expect(rule(".stop-button")).toMatch(/height:\s*28px/);
		expect(rule(".stop-ring")).toMatch(/position:\s*absolute/);
		expect(css).not.toContain("@property --stop-sweep");
		expect(css).not.toContain(".app[data-tauri] .stop-button::before");
	});

	it("keeps the draft editable while a session opens and blocks only the send", () => {
		// The old conversation stays on screen during a switch, so the next prompt
		// can be typed in the meantime; only the actions that talk to pi wait.
		expect(composer).toContain('const sendBlocked = status !== "ready" || opening !== null;');
		expect(composer).toMatch(/const canSend =\s*!sendBlocked/);
		expect(composer).not.toContain("disabled={disabled}");
		expect(composer).toMatch(/className="send-button"\s+disabled=\{!canSend\}/);
	});

	it("renders the send button as an icon-only control", () => {
		const sendBlock = composer.slice(composer.indexOf('className="send-button"'));
		expect(sendBlock).toContain('aria-label={t("composer.send")}');
		expect(sendBlock).toContain("<ArrowUpIcon");
		expect(sendBlock).not.toContain('>{t("composer.send")}');
		expect(rule(".send-button")).not.toContain("border-radius");
		expect(rule(".send-button")).toMatch(/width:\s*28px/);
		expect(rule(".send-button")).toMatch(/height:\s*28px/);
	});

	it("allows stopping compaction before any streaming event and preserves unsent drafts", () => {
		expect(composer).toContain("const busy = streaming || compacting;");
		expect(composer).toContain("{busy ? (");
		expect(composer).toContain('event.key === "Escape" && (streaming || compacting || pendingAutoContinue)');
		expect(composer).toContain("!sendBlocked && !compacting");
		expect(composer).toContain('t("composer.compacting")');
	});

	it("shows the automatic continuation and keeps a stop action reachable", () => {
		// A continuation after an upstream failure is not a run, so it has no stop
		// button in the running row; the strip is the only place the user can end it
		// before the turn appears in the transcript as if they had typed it.
		expect(composer).toContain("const pendingAutoContinue = autoContinue?.sessionKey === activeSessionKey");
		expect(composer).toContain('className="auto-continue-strip"');
		expect(composer).toContain('t("composer.autoContinueStop")');
		expect(rule(".auto-continue-strip")).toContain("display: flex");
		expect(rule(".auto-continue-strip .text-button")).toContain("margin-left: auto");
	});
});

describe("composer separation", () => {
	it("does not draw a divider above the composer", () => {
		// The composer's own elevated box already marks the boundary; the border
		// added a redundant second edge right above it.
		expect(rule(".composer")).not.toContain("border-top");
		// The transparent row must stay transparent, so nothing else paints an edge.
		expect(rule(".composer-inner")).not.toContain("border-top");
	});
});
