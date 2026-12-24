/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { rule } from "./helpers/layout";

it("shows session errors in the notice stack without a second banner", () => {
	const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
	expect(app).toContain("<Notices />");
	expect(app).not.toContain("statusMessage");
	expect(app).not.toContain("statusStderr");
});

describe("header band", () => {
	it("keeps the transcript header independent of the navigation shortcuts", () => {
		expect(rule(":root")).toContain("--panel-header-height:");
		expect(rule(".topbar")).toContain("height: var(--panel-header-height)");
		expect(rule(".sidebar-body > .sidebar-section.sessions-head")).not.toContain("--panel-header-height");
	});

	it("uses a quiet mixed-case section label", () => {
		const heading = rule(".sessions-head h2");
		expect(heading).toContain("font-size: var(--font-ui)");
		expect(heading).not.toContain("uppercase");
	});

	it("keeps the rail heading from being squeezed by a long session list", () => {
		expect(rule(".sidebar-body > .sidebar-section.sessions-head")).toMatch(/flex:\s*none/);
	});

	it("puts the workspace header's rule on the same line as the transcript's", () => {
		// The right rail used to paint its first section's top border just under
		// the titlebar, so its vertical border crossed a rule one band above the
		// transcript's: the left junction read as a cross and the right as a T.
		// The section drops that border and the header band carries the rule at
		// the shared header height instead. The doubled class matters: the shared
		// `.sidebar-section` rule follows this one and supplies the inset and the
		// top border, so an equal-specificity override would lose to it.
		expect(rule(".sidebar-section.workspace-section")).toMatch(/border-top:\s*none/);
		expect(rule(".sidebar-section.workspace-section")).toMatch(/padding-top:\s*0/);
		const head = rule(".workspace-section > .panel-head");
		// The header occupies a fixed grid track so long trees cannot shrink it.
		expect(rule(".workspace-section")).toContain("grid-template-rows: var(--panel-header-height) minmax(0, 1fr)");
		expect(head).toMatch(/border-bottom:\s*1px solid var\(--border\)/);
		// The rule must reach the rail's edge to join the vertical border; the
		// negative inline margin cancels the section's own inset.
		expect(head).toMatch(/margin:\s*0 -14px/);
	});
});

describe("startup session list", () => {
	const store = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/store.ts", import.meta.url)), "utf8");
	const sessions = readFileSync(
		fileURLToPath(new URL("../src/main/features/sessions/sessions.ts", import.meta.url)),
		"utf8",
	);

	it("does not expose a cross-project session list helper", () => {
		expect(sessions).not.toContain("listAllPiSessions");
	});

	it("clears stale sessions when the workspace changes", () => {
		expect(store).toContain("sessions: []");
	});
});

describe("session deletion", () => {
	const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
	const store = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/state.ts", import.meta.url)),
		"utf8",
	);

	it("deletes without asking for confirmation", () => {
		// Deleting moved to the OS trash when available, so a modal on every removal
		// was pure friction.
		expect(app).not.toContain("DeleteSessionsDialog");
		expect(store).not.toContain("pendingDelete");
		expect(store).not.toContain("confirmDelete");
		expect(store).toContain("deleteSelected");
		expect(store).toContain("deleteOne");
	});

	it("still validates paths and protects the open file in the main process", () => {
		const sessions = readFileSync(
			fileURLToPath(new URL("../src/main/features/sessions/sessions.ts", import.meta.url)),
			"utf8",
		);
		expect(sessions).toContain("assertDeletableSessionPath");
		expect(sessions).toContain("currently open");
	});
});

describe("header title", () => {
	const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
	const titles = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/lib/session-title.ts", import.meta.url)),
		"utf8",
	);
	const sidebar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectGroup.tsx", import.meta.url)),
		"utf8",
	);
	// The header, the rail's active row and the focused pane all read the title
	// through this hook, so it is the one place that has to resolve it.
	const titleHook = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/lib/use-session-title.ts", import.meta.url)),
		"utf8",
	);

	it("resolves the header title the same way the sidebar does", () => {
		// pi stores a name only after a rename, so `sessionName` alone left the
		// header saying "New session" while the sidebar showed the first prompt.
		expect(app).toContain("useActiveSessionTitle");
		expect(titleHook).toContain("activeSessionTitle");
		expect(app).not.toContain('sessionName || "New session"');
		expect(sidebar).toContain('from "../lib/session-title"');
		expect(titles).toContain("firstMessage");
	});

	it("titles the open sidebar row from the live transcript, not only the disk listing", () => {
		// A fresh session has no file until its first turn settles, so a row titled
		// only from `sessions` lagged behind the header for the whole first reply.
		// The open-session memo only applies to the genuinely open row: a row the
		// click is still opening has no transcript on screen yet and would read
		// "Untitled" until the answer lands, so it keeps its list-entry title.
		expect(sidebar).toContain("const title = activePath === entry.path ? activeTitle : sessionTitle(entry, locale);");
	});
});
