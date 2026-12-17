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

	it("puts model and thinking controls immediately before send", () => {
		const submit = composer.slice(composer.indexOf('className="composer-submit"'));
		expect(submit).toMatch(
			/<SessionConfigControl kind="model" \/>\s*<SessionConfigControl kind="thinking" \/>\s*<button className="send-button"/,
		);
		expect(rule(".composer-submit")).toContain("margin-left: auto");
		expect(rule(".session-config-control > button span")).toContain("text-overflow: ellipsis");
	});

	it("lists the available thinking levels and marks the current choice", () => {
		expect(dialog).toContain('t("picker.searchLevels")');
		expect(dialog).toContain('role="listbox"');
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

	it("prints the id beside the name only when it adds information", () => {
		// A name derived from the id (GLM-5.3-Flash / glm-5.3-flash) printed one
		// name twice; the detail helper decides, not the row template.
		expect(dialog).toContain("modelDetail(model)");
		expect(dialog).not.toContain(": model.id}");
	});

	it("does not render the keyboard hint row", () => {
		expect(composer).not.toContain("Enter to send");
	});

	it("draws the running stop control as an icon with a rolling ring", () => {
		// The label became a glyph so the control keeps one width in both locales, and
		// the sweeping ring is what tells the user the turn it ends is still running.
		expect(composer).toContain('className="stop-button"');
		expect(composer).not.toContain('data-variant="danger"');
		// Round and smaller than the 28px rail, so it reads as a halt control rather
		// than a second send button.
		expect(rule(".stop-button")).toMatch(/border-radius:\s*50%/);
		expect(rule(".stop-button")).toMatch(/width:\s*22px/);
		expect(rule(".stop-button::before")).toMatch(/animation:\s*stop-sweep-roll/);
		expect(rule(".stop-button::before")).toMatch(/mask-composite:\s*exclude/);
		// A registered angle is the only way to roll a gradient without rotating the
		// box its mask lives in.
		expect(css).toMatch(/@property --stop-sweep\s*\{[^}]*syntax:\s*"<angle>"/);
		expect(css).toMatch(/@keyframes stop-sweep-roll\s*\{\s*to\s*\{\s*--stop-sweep:\s*360deg;/);
	});

	it("keeps the draft editable while a session opens and blocks only the send", () => {
		// The old conversation stays on screen during a switch, so the next prompt
		// can be typed in the meantime; only the actions that talk to pi wait.
		expect(composer).toContain('const sendBlocked = status !== "ready" || opening !== null;');
		expect(composer).toMatch(/const canSend =\s*!sendBlocked/);
		expect(composer).not.toContain("disabled={disabled}");
		expect(composer).toContain('className="send-button" disabled={!canSend}');
	});

	it("allows stopping compaction before any streaming event and preserves unsent drafts", () => {
		expect(composer).toContain("{streaming || compacting ? (");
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
