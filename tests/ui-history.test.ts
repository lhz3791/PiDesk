/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { css, rule } from "./helpers/layout";

describe("session history tree", () => {
	it("hangs off its own header button with a bounded viewport", () => {
		// The outline is its own card behind the header's history button (see
		// `.header-card`), beside the context gauge rather than folded into it. A long
		// session has more rows than the card can show, so the list keeps a bounded
		// viewport and opens at the live end.
		const panel = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/history/components/HistoryPanel.tsx", import.meta.url)),
			"utf8",
		);
		expect(panel).toContain("window.pi.sessionTree(activePath)");
		const list = rule(".history-list");
		expect(list).toMatch(/overflow-y:\s*auto/);
		expect(list).toMatch(/min-height:\s*0/);
		expect(list).toMatch(/max-height:/);
		expect(rule(".header-card")).toMatch(/max-height:\s*min\(/);
	});

	it("opens from the session actions without threading state through the shell", () => {
		// The card owns its open flag and its read; App and the split grid no longer
		// carry a history callback down to every pane header.
		const actions = readFileSync(
			fileURLToPath(
				new URL("../src/renderer/src/features/sessions/components/SessionHeaderActions.tsx", import.meta.url),
			),
			"utf8",
		);
		const control = readFileSync(
			fileURLToPath(
				new URL("../src/renderer/src/features/sessions/components/SessionHistoryControl.tsx", import.meta.url),
			),
			"utf8",
		);
		expect(actions).toContain("<SessionHistoryControl");
		expect(actions).not.toContain("onHistory={");
		// The panel mounts with the card, so the tree is read when the card opens
		// rather than on every transcript frame.
		expect(control).toContain("{open ? (");
		expect(control).toContain("<HistoryPanel onClose={close} />");
		const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
		expect(app).not.toContain("HistoryDialog");
		expect(app).not.toContain("historyOpen");
	});

	it("keeps every row on one line, with the preview yielding first", () => {
		// A wrapped preview would turn an outline into a wall of text and hide the
		// node it belongs to.
		expect(rule(".history-text")).toMatch(/text-overflow:\s*ellipsis/);
		expect(rule(".history-text")).toMatch(/white-space:\s*nowrap/);
		expect(rule(".history-text")).toMatch(/min-width:\s*0/);
	});

	it("indents by fork lane, not by how deep the turn is", () => {
		// The old tree stepped right once per tool call, so one agentic turn became a
		// staircase. Indentation now follows `lane`, which only a fork opens; a chain
		// stays on one rail. The rail is positioned from the same variable so the
		// node and its line cannot drift apart.
		expect(rule(".history-row::before")).toContain("var(--lane");
		expect(rule(".history-node")).toContain("var(--lane");
		// Nothing in the row itself consumes a depth, so a deep turn cannot indent.
		expect(rule(".history-row")).not.toContain("depth");
		// A lane is a contiguous run: its rail is trimmed at the first and last row.
		expect(rule('.history-row[data-lane-top="false"]::before')).toMatch(/top:\s*50%/);
		expect(rule('.history-row[data-lane-bottom="false"]::before')).toMatch(/bottom:\s*50%/);
		// An unfolded turn hands its rail to the step list below it.
		expect(rule('.history-row[data-steps-open="true"]::before')).toMatch(/bottom:\s*0/);
	});

	it("marks the message a jump landed on, and only there", () => {
		// The flash is the only thing that finds the row the reader picked among
		// similar replies; it must be scope to the transcript's items.
		// The wash is a pseudo element so it fades by opacity and can be a gradient;
		// a solid rectangle of tint drew edges of its own around the message.
		expect(rule(".transcript [data-item-id].is-focused")).toMatch(/position:\s*relative/);
		const wash = rule(".transcript [data-item-id].is-focused::after");
		expect(wash).toMatch(/radial-gradient\(/);
		// Two breaths out of four half cycles: no plateau stops, so the easing does not
		// restart and stall at every keyframe.
		expect(wash).toMatch(/animation:\s*transcript-focus 900ms ease-in-out 4 alternate/);
		expect(wash).toMatch(/opacity:\s*0/);
		expect(css).toContain("@keyframes transcript-focus");
		expect(css).toMatch(/@keyframes transcript-focus \{[^}]*opacity:/);
		// A user message is a bubble, so the whole row must stay flat and the mark
		// goes on the bubble as a ring: the row is mostly empty space beside it.
		expect(rule('.transcript [data-item-id].is-focused[data-kind="user"]')).toMatch(/animation:\s*none/);
		// The row behind the bubble carries no wash at all.
		expect(rule('.transcript [data-item-id].is-focused[data-kind="user"]::after')).toMatch(/content:\s*none/);
		expect(rule('.transcript [data-item-id].is-focused[data-kind="user"] .message-body::after')).toMatch(
			/animation:\s*transcript-focus-bubble/,
		);
		expect(css).toContain("@keyframes transcript-focus-bubble");
		expect(css).toMatch(/@keyframes transcript-focus-bubble \{[^}]*opacity:/);
		// Three breaths, not one: the mark pulses until it is either seen or gone, and
		// the JS that clears the class has to run for as long as the animation does.
		expect(rule(".transcript [data-item-id].is-focused::after")).toMatch(
			/animation:\s*transcript-focus 900ms ease-in-out 4 alternate/,
		);
		expect(rule('.transcript [data-item-id].is-focused[data-kind="user"] .message-body::after')).toMatch(
			/transcript-focus-bubble 900ms ease-in-out 4 alternate/,
		);
		expect(rule('.history-row[data-jumpable="true"]')).toMatch(/cursor:\s*pointer/);
		// The preview span is what the pointer lands on, so a jump must not require the
		// click to hit the row element itself; and the flash goes off before the next
		// one goes on, or every target visited during one visit stays marked.
		const dialog = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/history/components/HistoryRow.tsx", import.meta.url)),
			"utf8",
		);
		expect(dialog).toContain("!selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)");
		// The cursor's promise is painted too: a row that answers a click underlines
		// itself on hover instead of staying flat.
		expect(rule('.history-row[data-jumpable="true"]:hover')).toMatch(/background:\s*var\(--hover\)/);
		const transcript = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Transcript.tsx", import.meta.url)),
			"utf8",
		);
		// The class must not be cleared while the animation is still breathing.
		expect(transcript).toContain("export const FOCUS_FLASH_MS = 3600;");
		expect(transcript).toContain('flashing.current.element.classList.remove("is-focused")');
		expect(transcript).toContain("pendingJump.current = requestAnimationFrame(place)");
		// The fork is a glyph before the time, not a reserved column after it: only a
		// prompt can fork, so an empty slot left most rows with a wide unused margin on
		// the right. The timestamp is the row's right edge on every row, and the row
		// keeps the same 6px inset the context card's rows keep beside their figures.
		expect(css).not.toContain(".history-fork-slot");
		expect(dialog.indexOf('className="history-fork"')).toBeLessThan(dialog.indexOf('className="history-time"'));
		expect(rule(".history-row")).toMatch(/padding:\s*4px 6px/);
	});

	it("folds a turn's tool calls into a list under it", () => {
		// The calls are a detail of the turn: they share its rail as a fainter line
		// and only take height once they are opened.
		const steps = rule(".history-step-list");
		expect(steps).toMatch(/padding-bottom/);
		expect(rule(".history-step-list::before")).toContain("var(--lane");
		expect(steps).toMatch(/flex-direction:\s*column/);
		expect(rule(".history-step-text")).toMatch(/text-overflow:\s*ellipsis/);
	});
});
