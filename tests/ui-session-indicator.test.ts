/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { css, rule } from "./helpers/layout";

describe("session row indicator", () => {
	it("wraps the spinner ring and completion dot onto the harness icon", () => {
		const mark = rule(".session-mark");
		expect(mark).toMatch(/position:\s*absolute/);
		expect(mark).toContain("inset: 0");
		expect(mark).toContain("pointer-events: none");
		const badge = rule(".session-harness-badge");
		expect(badge).toMatch(/position:\s*relative/);
		expect(badge).toContain("width: 20px");
		expect(badge).toContain("height: 20px");
		for (const [tone, color] of [
			["good", "success"],
			["slow", "warning"],
			["alert", "alert"],
			["bad", "danger"],
		] as const) {
			expect(rule(`.session-mark[data-tone="${tone}"]`)).toContain(`color: var(--${color})`);
		}
		const finished = rule('.session-mark[data-state="finished"]');
		expect(finished).toContain("background: var(--success)");
		expect(finished).toContain("border-radius: 50%");
		expect(finished).not.toContain("animation");
	});

	it("keeps the run indicator beside the neutral active highlight", () => {
		expect(rule('.session-row[data-active="true"]')).toContain("background: var(--hover-strong)");
		// The row itself carries the state in every row shape, so the edge mark
		// survives a rename and selection mode.
		const row = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/SessionRow.tsx", import.meta.url)),
			"utf8",
		);
		expect(row).toContain("data-run={mark?.state}");
		expect(row).not.toContain("session-dot");
	});

	it("colours the whole status pill by the dot's rate band", () => {
		const pill = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/status/components/StatusPill.tsx", import.meta.url)),
			"utf8",
		);
		expect(pill).toContain("rateTone(liveRate)");
		expect(pill).toContain("data-rate={rate}");
		// The dot inherits the pill's colour instead of carrying a band of its own, so
		// the breathing light can never disagree with the label it sits next to.
		expect(rule(".dot")).toContain("background: currentColor");
		for (const [tone, color] of [
			["good", "success"],
			["slow", "warning"],
			["alert", "alert"],
			["bad", "danger"],
		] as const) {
			const band = rule(`.pill[data-rate="${tone}"]`);
			expect(band).toContain(`color: var(--${color})`);
			expect(band).toContain(`border-color: var(--${color}-border)`);
		}
	});

	it("highlights the clicked row while it opens without fading its text", () => {
		const sidebar = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectGroup.tsx", import.meta.url)),
			"utf8",
		);
		// A locked preview owns the highlight while the writable conversation stays active underneath.
		expect(sidebar).toContain("const selectedPath = openingPath ?? previewPath ?? activePath;");
		expect(sidebar).toContain("const isActive = selectedPath === entry.path;");
		const tree = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectTree.tsx", import.meta.url)),
			"utf8",
		);
		expect(tree).toContain("const activePath = usePiStore((state) => state.activePath);");
		expect(sidebar).not.toContain("data-busy");
		expect(css).not.toContain('.session-row[data-busy="true"]');
	});

	it("keeps the selection bar's archive and delete actions side by side", () => {
		// The bar carries two batch actions now. They must stay a fixed pair: the
		// count gives way first, otherwise a long "12 selected" label in the narrow
		// rail could wrap the destructive button out of reach.
		const actions = rule(".selection-actions");
		expect(actions).toContain("display: grid");
		expect(actions).toContain("grid-template-columns: repeat(2, 1fr)");
		expect(actions).toMatch(/flex:\s*none/);
		expect(rule(".selection-count")).toMatch(/min-width:\s*0/);
		expect(rule(".selection-actions button")).toContain("white-space: nowrap");
	});

	it("gives archived rows the same overflow menu as live ones", () => {
		// Restore used to sit as a permanent text link on every archived row, which
		// crowded the title and left delete unreachable. Archived rows now carry the
		// same three-dot menu: restore and delete live there, while the title keeps
		// the width it needs.
		const sidebar = readFileSync(
			fileURLToPath(
				new URL("../src/renderer/src/features/sessions/components/ArchivedSessionRow.tsx", import.meta.url),
			),
			"utf8",
		);
		expect(sidebar).toContain("onRestore={() => void restoreOne(entry.path)}");
		expect(sidebar).toContain("onDelete={() => void deleteOne(entry.path)}");
		expect(sidebar).not.toContain("restore-button");
		expect(css).not.toContain(".restore-button");
	});

	it("opens an archived row as a read-only preview", () => {
		const sidebar = readFileSync(
			fileURLToPath(
				new URL("../src/renderer/src/features/sessions/components/ArchivedSessionRow.tsx", import.meta.url),
			),
			"utf8",
		);
		// Archiving no longer hides the history completely: the title reads it in the
		// main column without restoring the file or touching the open session.
		expect(sidebar).toContain("onClick={() => void previewSession(entry)}");
		expect(sidebar).toContain("data-active={previewed}");
		// The row under the preview keeps the open session's highlight at full contrast.
		expect(rule('.session-row[data-archived="true"][data-active="true"] .session-open')).toContain("opacity: 1");
	});

	it("makes the whole row the click target, not just its title", () => {
		const sidebar = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/SessionRow.tsx", import.meta.url)),
			"utf8",
		);
		// The handler used to fill the title button only, so a click on a fork's
		// indent or on the strip the menu reserves did nothing at all. The row carries
		// the click now: every painted pixel of it opens that session.
		expect(sidebar).toContain(
			"onClick={renaming ? undefined : () => void openWorkspaceSession(projectKey, entry.path)}",
		);
		expect(sidebar).toContain("onDoubleClick={renaming || !canRename ? undefined : startRename}");
		expect(rule(".session-row")).toMatch(/cursor:\s*pointer/);
		// A double click reports twice before the first answer lands; the store drops
		// the second so one row cannot start two switches.
		const store = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/store.ts", import.meta.url)), "utf8");
		expect(store).toContain("path === (get().opening?.path ?? get().activePath)");
	});

	it("keeps the archive one click away in the project heading", () => {
		const sidebar = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url)),
			"utf8",
		);
		expect(sidebar).not.toContain('role="tablist"');
		expect(sidebar).toContain('t(archiveOpen ? "sidebar.hideArchive" : "sidebar.showArchive")');
		expect(sidebar).toContain("if (archiveOpen) closeArchive();");
		expect(sidebar).toContain("else openArchive();");
		expect(sidebar).toContain("data-active={archiveOpen}");
		expect(sidebar).toContain("aria-pressed={archiveOpen}");
	});

	it("labels the archived list without a count", () => {
		const sidebar = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url)),
			"utf8",
		);
		// The heading is a state label, not a tally: a number next to it made the rail
		// read like a second list title and grew with every archive.
		expect(sidebar).toContain('? t("sidebar.archived")');
		expect(sidebar).not.toContain("sidebar.archivedCount");
	});

	it("highlights the archive link while the archived list is showing", () => {
		expect(rule('.archive-button[data-active="true"]')).toContain("background: var(--hover-strong)");
	});

	it("adds a project from the heading in both lists", () => {
		const sidebar = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url)),
			"utf8",
		);
		expect(sidebar).toContain('t("projects.add")');
		expect(sidebar).toContain("<AddProjectIcon />");
		expect(rule(".sessions-head .icon-button svg")).toContain("width: 17px");
	});

	it("restores archived rows through the same selection bar as delete", () => {
		const sidebar = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectTree.tsx", import.meta.url)),
			"utf8",
		);
		// The archived list is selectable like the live one: checkboxes, select-all and
		// a batch button. A separate "restore all" was a second, inconsistent model.
		expect(sidebar).toContain("data-selecting={selecting}");
		expect(sidebar).toContain("restoreSelected");
		expect(sidebar).toContain('t("sidebar.restore")');
		// The count already lives in the bar's label, so the buttons stay plain verbs.
		for (const key of ["sidebar.archiveCount", "sidebar.restoreCount", "sidebar.deleteCount"]) {
			expect(sidebar, key).not.toContain(key);
		}
		expect(sidebar).not.toContain("restoreAllArchived");
		expect(sidebar).not.toContain('t("sidebar.restoreAll")');
	});

	it("hides the dot on the open session", () => {
		const sidebar = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectGroup.tsx", import.meta.url)),
			"utf8",
		);
		expect(sidebar).toContain("!isRunning && !isActive && Boolean(finished[entry.path])");
		expect(sidebar).toContain("rateTone(rates[entry.path])");
	});
});

describe("session row date", () => {
	const row = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/SessionRow.tsx", import.meta.url)),
		"utf8",
	);

	it("shows age at the trailing edge and keeps full details in the tooltip", () => {
		expect(row).toContain("formatRelativeTime(entry.modified, locale)");
		expect(row).toContain("sessionRowHint(entry, title, locale)");
		expect(rule(".session-item-age")).toContain("flex: none");
		expect(rule(".session-item-age")).toContain("margin-left: auto");
	});
});
