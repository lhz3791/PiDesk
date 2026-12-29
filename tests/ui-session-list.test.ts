/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mediaBlock, rule } from "./helpers/layout";

describe("session drawer navigation", () => {
	const sidebar = readFileSync(
		new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url),
		"utf8",
	);

	it("dismisses the drawer for both new-session buttons, split and open", () => {
		expect(sidebar).toMatch(
			/closest\("button\.session-open, \[data-new-session\], \[data-new-split-session\]"\)[\s\S]*?onNavigate\?\.\("open"\)/,
		);
	});

	it("reveals the drop target as soon as a session drag starts", () => {
		expect(sidebar).toMatch(
			/onDragStart=[\s\S]*?if \(hasSessionDrag\(event\.dataTransfer\.types\)\) onNavigate\?\.\("drag"\)/,
		);
	});
});

describe("session menu trigger", () => {
	const sidebar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/SessionRow.tsx", import.meta.url)),
		"utf8",
	);

	it("centres the dots with flexbox instead of a baseline-anchored glyph", () => {
		// The "⋯" character sits on the text baseline, which pushed it above centre.
		expect(sidebar).toContain("row-menu-dots");
		expect(sidebar).not.toContain("⋯");
		expect(rule(".row-menu-dots")).toContain("align-items: center");
	});

	it("keeps the rows one width whether or not the list scrolls", () => {
		// The archived list is usually the long one, so its rows lost the scrollbar's
		// 10px and sat narrower than the live list's. Reserving the gutter on every
		// list gives both views the same row width, and it no longer changes when a
		// list crosses the overflow threshold.
		const list = rule(".session-list");
		expect(list).toContain("scrollbar-gutter: stable");
		// An overlay scrollbar contributes no gutter on WebKitGTK.
		expect(list).toContain("padding: 0 8px");
	});
});

describe("session row hit area", () => {
	it("opens the session from the whole highlighted row, edges included", () => {
		// The highlight is painted on the row while the click lands on the open
		// button, so the padding has to live on the button: padding kept on the row
		// made the painted band wider than the target that answers a click.
		expect(rule(".session-row")).not.toMatch(/\bpadding:/);
		expect(rule(".session-open")).toMatch(/border:\s*1px solid transparent/);
		// The left inset carries a forked row's indent; the right one is only the
		// row's breathing room, because the menu's slot is not reserved while the
		// trigger is hidden.
		expect(rule(".session-open")).toMatch(/padding:\s*4px 9px 4px calc\(9px \+ var\(--fork-indent/);
		// The menu floats over the target instead of taking a column out of it, and
		// the space it reserves on the right stays part of the open target.
		const menu = rule(".row-menu");
		expect(menu).toMatch(/position:\s*absolute/);
		expect(menu).toMatch(/right:\s*8px/);
	});

	it("only indents for the menu while the menu is on screen", () => {
		// Reserving the slot on every row left a blank band at the right end and cut
		// the titles short. The inset moves out with the trigger's fade, so the row
		// reads full width until the button appears.
		const showing = rule(".session-row:hover .session-open,\n.session-row:has(.row-menu:focus-within) .session-open");
		expect(showing).toMatch(/padding-right:\s*38px/);
		// Touch has no hover, so there the trigger is permanent and so is its slot.
		expect(mediaBlock("(hover: none)")).toMatch(/\.session-open {\s*padding-right: 38px/);
	});

	it("draws the keyboard ring inside the row", () => {
		// The default ring paints outside the button's box, and the list's scroll
		// edge cut it off at the rail — an inset accent ring stays whole and matches
		// the active bar beside it.
		const ring = rule('.session-open:focus-visible,\n.session-list[data-selecting="true"] .session-row:focus-visible');
		expect(ring).toMatch(/outline:\s*2px solid var\(--accent\)/);
		expect(ring).toMatch(/outline-offset:\s*-2px/);
	});

	it("keeps selection rows a single button end to end", () => {
		// In selection mode the row itself is the toggle, so the padding it no longer
		// carries in the normal view has to come back or the row collapses.
		expect(rule('.session-list[data-selecting="true"] .session-row')).toMatch(/padding:\s*4px 9px/);
	});

	it("gives the title and age a single line and yields the age to the hover menu", () => {
		expect(rule(".session-row-text")).toContain("align-items: center");
		expect(rule(".session-item-title")).toContain("text-overflow: ellipsis");
		expect(rule(".session-item-title")).toContain("white-space: nowrap");
		expect(rule(".session-open")).toContain("min-height: 32px");
		expect(rule(".project-body")).toContain("gap: 1px");
		expect(
			rule(
				".session-row:has(.row-menu):hover .session-item-age,\n.session-row:has(.row-menu:focus-within) .session-item-age",
			),
		).toContain("display: none");
	});

	it("never lets chrome swallow a click meant for the row", () => {
		expect(rule(".session-mark")).toContain("pointer-events: none");
		expect(rule(".row-menu")).toContain("pointer-events: none");
	});

	it("paints the open menu over the rows below it", () => {
		// The floating trigger carries a transform, which makes it a stacking context
		// of its own, so the popover's z-index cannot reach past it. Without the bump
		// the rows below — positioned for their own overlays — painted over the open
		// menu and their hover tint showed through it.
		expect(rule(".row-menu")).toMatch(/z-index:\s*30/);
	});
});

describe("session menus", () => {
	const sidebar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/SessionRow.tsx", import.meta.url)),
		"utf8",
	);

	it("pins a session from its row menu", () => {
		// The pin lives with the row's other actions in the overflow menu, not as a
		// second always-visible control on the row. Archived rows cannot pin: the
		// offer only exists where a live session can carry it.
		expect(sidebar).toContain("onTogglePin");
		expect(sidebar).toContain('t("sidebar.pin")');
		expect(sidebar).toContain('t("sidebar.unpin")');
		expect(sidebar).toContain("session-pin-mark");
	});

	it("does not use an ellipsis on actions that do not open a further prompt", () => {
		// `Rename` opens an inline field in place, not another dialog, so the "…"
		// convention (more input required) does not apply.
		expect(sidebar).toContain('t("sidebar.rename")');
		expect(sidebar).toContain('t("sidebar.delete")');
		// The row is already a session, so the extra word is noise.
		expect(sidebar).not.toContain("Delete session");
	});

	it("keeps row actions in the overflow menu only", () => {
		// Right-clicking a row used to open a second menu offering the same actions.
		// The row now has exactly one place for open, select, archive and delete.
		expect(sidebar).not.toContain("onContextMenu");
		expect(sidebar).not.toContain("openContextMenu");
	});

	it("sizes menus to their content instead of a fixed width", () => {
		// A fixed min-width left a short item like "Rename" with ~75px of dead space.
		expect(rule(".row-menu-popover")).toContain("width: max-content");
		expect(rule(".row-menu-popover")).toContain("min-width: 0");
	});

	it("truncates long labels rather than widening the menu", () => {
		expect(rule(".row-menu-item")).toContain("text-overflow: ellipsis");
	});

	it("renames inside the row instead of collapsing it to one line", () => {
		// The field used to replace the whole row body, so the age-and-count line
		// vanished and the row shrank for as long as the rename was open. It now
		// swaps in for the title line only, and its border plus padding are paid
		// back by a negative margin so the box stays title-height.
		expect(sidebar).toContain("editor={");
		expect(sidebar).toMatch(/editor\?: ReactNode/);
		expect(rule(".rename-field")).toMatch(/line-height:\s*inherit/);
		expect(rule(".rename-field")).toMatch(/margin:\s*-1px 0/);
	});
});

describe("session rail forks", () => {
	it("indents a forked row without losing its click target", () => {
		// The indent is a custom property on the row and padding on the target, so the
		// hover background and the click still cover the full row width.
		expect(rule(".session-open")).toContain("var(--fork-indent");
		expect(rule('.session-list[data-selecting="true"] .session-row')).toContain("var(--fork-indent");
		expect(rule(".session-fork-mark")).toContain("display: inline-block");
	});
});
