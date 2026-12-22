/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { sessionSearchRows, filterSessionTitles } from "../src/renderer/src/features/sessions/lib/session-search";
import {
	projectDropAfter,
	resolveProjectDropTarget,
	type ProjectDrag,
} from "../src/renderer/src/features/sessions/lib/use-project-drag";
import { ProjectGroup } from "../src/renderer/src/features/sessions/components/ProjectGroup";
import { canMutateSessions } from "../src/renderer/src/features/sessions/lib/project-tree";
import { Sidebar } from "../src/renderer/src/features/sessions/components/Sidebar";
import { DEFAULT_UI_SETTINGS, type UiSettings } from "../src/shared/domain/settings";
import { css, mediaBlock, rule } from "./helpers/layout";

describe("project tree", () => {
	const sidebar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url)),
		"utf8",
	);
	const tree = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectTree.tsx", import.meta.url)),
		"utf8",
	);
	const group = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectGroup.tsx", import.meta.url)),
		"utf8",
	);
	const main = readFileSync(fileURLToPath(new URL("../src/main/app/settings-store.ts", import.meta.url)), "utf8");

	it("lists every open project as a folder with its sessions under it", () => {
		// The rail used to name one folder and put the others in a dropdown, then
		// listed one project's sessions. Multi-project work needs every project on
		// screen, each with its own conversations grouped underneath.
		expect(sidebar).toContain("<ProjectTree");
		expect(sidebar).toContain('t("projects.heading")');
		expect(sidebar).not.toContain("WorkspaceSwitcher");
		expect(tree).toContain("projectListings");
		expect(group).toContain("sessionFamilyRows");
		expect(group).toContain("<FolderIcon");
		expect(group).not.toContain("<ChevronDownIcon");
		expect(group).toContain("open={unfolded}");
		expect(group).toContain('className="project-toggle"');
		expect(rule(".project-head:has(.project-toggle:enabled:hover)")).toContain("background: var(--hover)");
		expect(rule('.project-group[data-active="true"] .project-toggle,\n.project-toggle:enabled:hover')).toContain(
			"color: var(--text)",
		);
	});

	it("keeps the selection button between archive and add when there are no sessions", () => {
		const html = renderToStaticMarkup(createElement(Sidebar));
		const actions = html.match(/<div class="head-actions">(.*?)<\/div>/s)?.[1];
		const buttons = actions?.match(/<button\b[^>]*>/g);
		expect(buttons).toHaveLength(3);
		expect(buttons?.[0]).toContain("archive-button");
		expect(buttons?.[1]).toContain("选择会话");
		expect(buttons?.[1]).toContain("disabled");
		expect(buttons?.[2]).not.toContain("disabled");
	});

	it("starts a session from the folder row", () => {
		// New session belongs to the project it starts in. Opening a session beside
		// the active one is the session row's own action, so the folder row keeps
		// only its quiet trio: new session, new split session and close.
		expect(group).toContain('t("projects.newSession"');
		expect(group).toContain("newSession({ cwd: listing.cwd })");
		expect(group).toContain("<NewSessionIcon />");
		// Starting a conversation in split view is the same press with the column on
		// screen kept beside it, so it sits next to the plain new-session action.
		expect(group).toContain('t("projects.newSplitSession"');
		expect(group).toContain("newSplitSession(listing.cwd)");
		expect(group).toContain("<NewSplitSessionIcon />");
		expect(group).toContain("closeWorkspace(listing.key)");
		expect(group).not.toContain("SplitIcon");
		expect(group).not.toContain("startProjectTask");
		// The folder row carries only its mark, name and actions: no session count
		// and no run state, so the tree stays quiet while work happens below it.
		expect(group).not.toContain("project-meta");
		expect(group).not.toContain("project-activity");
		expect(group).not.toContain("projects.running");
		// The actions match the heading's icon-button: same square and radius, so
		// the two rows read as one rail of equally shaped controls.
		expect(rule(".project-action")).toMatch(/width:\s*24px/);
		expect(rule(".project-action")).not.toContain("border-radius");
		// The icons sit under the name: the faintest text tone and a hairline
		// stroke, so the row's chrome never competes with it.
		expect(rule(".project-action")).toMatch(/color:\s*var\(--text-faint\)/);
		expect(css).not.toMatch(/\.project-action svg\s*\{[^}]*stroke-width/);
		// Hover fills the button's square like the heading's actions, and lifts the
		// tone only to the name's colour — accent stays the open session's cue,
		// danger never lights.
		expect(rule(".project-action:hover")).toMatch(/background:\s*var\(--hover\)/);
		expect(rule(".project-action:hover")).toMatch(/color:\s*var\(--text-muted\)/);
		expect(group).toContain("<CrossIcon");
		expect(sidebar).toContain("<CrossIcon");
		expect(sidebar).toContain("openWorkspaceDialog");
	});

	it("folds the folder body as one motion", () => {
		// The body stays mounted between 1fr and 0fr so a fold reads as a move; a
		// conditional mount made the rows under a folder appear and vanish at once.
		expect(group).toContain('className="project-fold-region"');
		expect(group).toContain("inert={!unfolded}");
		expect(rule(".project-fold-region")).toMatch(/transition:\s*grid-template-rows/);
		expect(rule('.project-fold-region[data-expanded="false"]')).toMatch(/grid-template-rows:\s*0fr/);
		// The one column must shrink below the rows' intrinsic width: a nowrap title
		// would otherwise hold an auto track at the full text width, and in a narrow
		// drawer the row's right end — the row-menu zone — gets clipped instead of
		// the title ellipsizing.
		expect(rule(".project-fold-region")).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
		// Clipped while folded or moving, but not at rest: a row menu hangs below
		// its own row and must not be cut off by the fold wrapper.
		expect(rule('.project-fold-region[data-expanded="false"],\n.project-fold-region[data-animating="true"]')).toMatch(
			/overflow:\s*hidden/,
		);
		expect(rule(".project-fold-region")).not.toContain("overflow");
	});

	it("reveals the folder actions on row hover", () => {
		// A project's buttons belong to it alone: the idle tree shows none of them,
		// and hovering one bar brings up just that bar's pair. The reveal is the
		// real button (chip, tone lift) fading in, not a bare glyph popping in.
		expect(rule(".project-action")).toMatch(/opacity:\s*0/);
		expect(rule(".project-action")).toMatch(/opacity 0\.12s ease/);
		expect(css).toMatch(/\.project-head:hover \.project-action,[\s\S]{0,80}opacity:\s*1/);
		expect(css).toContain(".project-head:focus-within .project-action");
		expect(css).toContain(".project-action:focus-visible");
	});

	it("keeps the button slot closed until the buttons are on screen", () => {
		// A slot held open for an invisible button is a blank band at the row's
		// right end and characters the name never gets. The group folds to nothing
		// at rest and the name gives the room back only while it fades in.
		expect(rule(".project-actions")).toMatch(/max-width:\s*0/);
		expect(rule(".project-actions")).toMatch(/max-width 0\.12s ease/);
		const showing = rule(".project-head:hover .project-actions,\n.project-head:focus-within .project-actions");
		// 76px is the widest trio the head can hold: three 24px squares and gaps.
		expect(showing).toMatch(/max-width:\s*76px/);
		// Touch has no hover, so the buttons never leave and their slot is kept.
		expect(mediaBlock("(hover: none)")).toMatch(/\.project-actions {\s*max-width: 76px/);
	});

	it("folds a long project behind one control and lifts pinned rows", () => {
		// A folder with many sessions must not flood the rail: families past the
		// first five fold, and a pin moves a family above the recency order.
		expect(group).toContain("splitVisibleRows");
		expect(group).toContain("pinnedSessions");
		expect(group).toContain('t("projects.showMore"');
		expect(group).toContain('t("projects.showLess")');
		expect(group).toContain('className="session-more"');
		// The pin mark explains an unusual row order, so it stays as quiet as the
		// fork arrow it sits beside.
		expect(rule(".session-pin-mark")).toContain("display: inline-block");
		expect(rule(".session-pin-mark")).toMatch(/color:\s*var\(--text-faint\)/);
		// The fold control is plain text, not a box: the fold above it is the read,
		// and only hover reaches the name's tone.
		expect(rule(".session-more")).toMatch(/color:\s*var\(--text-muted\)/);
		expect(rule(".session-more:hover")).toMatch(/color:\s*var\(--text\)/);
	});

	it("remembers a folded project across launches", async () => {
		// Folding used to live in the tree's own state, so every launch laid every
		// project out again. It is a stored preference now, kept with the theme: the
		// rail reads the folded list from the UI store and main persists it.
		expect(tree).toContain("state.foldedProjects");
		expect(tree).toContain("toggleFoldedProject");
		expect(tree).not.toContain("useState");
		expect(DEFAULT_UI_SETTINGS.foldedProjects).toEqual([]);
		expect(main).toContain("foldedProjects: settings.foldedProjects ?? DEFAULT_UI_SETTINGS.foldedProjects");
		expect(main).toContain("foldedProjects: isStringList(patch.foldedProjects)");
		const tool = readFileSync(fileURLToPath(new URL("../src/main/tauri.ts", import.meta.url)), "utf8");
		expect(tool).toContain('"pi:set-ui-settings": patchUiSettings');

		const saved: Partial<UiSettings>[] = [];
		vi.stubGlobal("window", {
			pi: {
				setUiSettings: async (patch: Partial<UiSettings>) => {
					saved.push(patch);
					return { ...DEFAULT_UI_SETTINGS, ...patch };
				},
			},
		});
		try {
			const { useUiStore } = await import("../src/renderer/src/app/settings-store");
			await useUiStore.getState().toggleFoldedProject("/w-a");
			expect(useUiStore.getState().foldedProjects).toEqual(["/w-a"]);
			await useUiStore.getState().toggleFoldedProject("/w-a");
			expect(useUiStore.getState().foldedProjects).toEqual([]);
		} finally {
			vi.unstubAllGlobals();
		}
		// Each toggle is written as it happens, so a relaunch starts folded again.
		expect(saved).toEqual([{ foldedProjects: ["/w-a"] }, { foldedProjects: [] }]);
	});
});

describe("project rows and session title search", () => {
	const sessions = Array.from({ length: 7 }, (_, i) => ({
		path: `/project/${i}.jsonl`,
		id: String(i),
		name: `Session ${i}`,
		cwd: "/project",
		created: "2026-01-01T00:00:00Z",
		modified: "2026-01-01T00:00:00Z",
		messageCount: 5,
		firstMessage: i === 6 ? "Investigate layout" : "Hello",
	}));
	const base: ComponentProps<typeof ProjectGroup> = {
		listing: { key: "/project", cwd: "/project", label: "PiDesk", active: true, sessions, archivedSessions: [] },
		activeTitle: "Live title",
		activePath: "/project/0.jsonl",
		running: {},
		finished: {},
		rates: {},
		selection: null,
		selecting: false,
		archiveOpen: false,
		ready: true,
		expanded: false,
		onToggleExpanded: vi.fn(),
		canClose: false,
	};
	const render = (props: Partial<typeof base>) =>
		renderToStaticMarkup(createElement(ProjectGroup, { ...base, ...props }));

	it("shows a spinner only for running sessions and a steady mark for unseen completions", () => {
		for (const selecting of [false, true]) {
			const html = render({
				expanded: true,
				selecting,
				selection: selecting ? [] : null,
				running: { [sessions[0]!.path]: true },
				finished: { [sessions[1]!.path]: true },
			});
			expect(html.match(/class="session-mark"/g)).toHaveLength(2);
			expect(html).toMatch(/class="session-mark" data-state="running"[^>]*><svg/);
			expect(html).toMatch(/class="session-mark" data-state="finished"[^>]*><\/span>/);
		}
	});

	it("keeps the fork and pin marks small and out of the session name", () => {
		const [parent, child] = sessions;
		const listing = { ...base.listing, sessions: [parent, { ...child, forkedFrom: parent.id }] };
		const html = render({ listing, expanded: true, pinnedSessions: [parent.path] });
		for (const mark of ["session-fork-mark", "session-pin-mark"]) {
			const svg = html.match(new RegExp(`<svg[^>]*${mark}[^>]*>`))?.[0];
			expect(svg).toContain('width="11"');
			expect(svg).toContain('aria-hidden="true"');
		}
	});

	it("centers the tick on the ring and leaves unselected rings empty", () => {
		const html = render({ expanded: true, selecting: true, selection: [sessions[0]!.path] });
		const marks = html.match(/<svg[^>]*selection-mark[^>]*>.*?<\/svg>/g) ?? [];
		expect(marks).toHaveLength(sessions.length);
		const checked = marks.filter((svg) => svg.includes("<path"));
		expect(checked).toHaveLength(1);
		expect(checked[0]).toContain('<circle cx="12" cy="12"');
		const points =
			checked[0]
				?.match(/<path d="M([\d. ]+)"/)?.[1]
				?.split(" ")
				.map(Number) ?? [];
		for (const axis of [0, 1]) {
			const values = points.filter((_, i) => i % 2 === axis);
			expect((Math.min(...values) + Math.max(...values)) / 2).toBe(12);
		}
	});

	it("changes only the folder icon when the project opens", () => {
		const folder = (expanded: boolean) =>
			render({ expanded }).match(/class="project-toggle"[^>]*>(.*?)<span class="project-name"/s)?.[1];
		expect(folder(true)).not.toBe(folder(false));
		for (const expanded of [true, false]) expect(folder(expanded)?.match(/<svg/g)).toHaveLength(1);
	});

	it("searches visible titles across projects independently of the tree, newest first", () => {
		const other = {
			...base.listing,
			key: "other",
			label: "Other",
			sessions: [{ ...sessions[6]!, name: undefined, path: "/other", modified: "2026-02-10T00:00:00Z" }],
		};
		const rows = sessionSearchRows([base.listing, other], false, base.activePath, base.activeTitle, "en");
		expect(filterSessionTitles(rows, "")[0]?.key).toBe("other");
		expect(filterSessionTitles(rows, " LIVE ")[0]?.title).toBe("Live title");
		expect(filterSessionTitles(rows, "session 6")[0]?.title).toBe("Session 6");
		expect(filterSessionTitles(rows, "layout").map((row) => row.title)).toEqual(["Investigate layout"]);
		expect(filterSessionTitles(rows, "pidesk")).toEqual([]);
		expect(sessionSearchRows([base.listing], true, undefined, "", "en")).toEqual([]);
		expect(base.onToggleExpanded).not.toHaveBeenCalled();
	});

	it("exposes all rows for batch selection even when the folder starts folded", () => {
		const html = render({ selecting: true, selection: [] });
		expect(html).toContain('aria-expanded="true"');
		expect(html.match(/class="session-row"/g)).toHaveLength(7);
	});

	it("resolves pointer drop targets cleanly without HTML5 drag ghosts", () => {
		const order = ["/a", "/b", "/c"];
		// Adjacent drops never show a no-op edge, even when hovering a tall header's top half.
		expect(projectDropAfter(order, "/a", "/b", 0.1)).toBe(true);
		expect(projectDropAfter(order, "/b", "/a", 0.9)).toBe(false);
		// Non-adjacent drops split cleanly at the vertical midpoint.
		expect(projectDropAfter(order, "/a", "/c", 0.4)).toBe(false);
		expect(projectDropAfter(order, "/a", "/c", 0.6)).toBe(true);
		expect(projectDropAfter(order, "/a", "/a", 0.5)).toBeUndefined();

		const rects = [
			{ key: "/a", top: 0, bottom: 40 },
			{ key: "/b", top: 46, bottom: 146 },
			{ key: "/c", top: 152, bottom: 192 },
		];
		expect(resolveProjectDropTarget(order, rects, "/a", 60)).toEqual({ key: "/b", after: true });
		expect(resolveProjectDropTarget(order, rects, "/a", 149)).toEqual({ key: "/b", after: true });
		expect(resolveProjectDropTarget(order, rects, "/a", 160)).toEqual({ key: "/c", after: false });
		expect(resolveProjectDropTarget(order, rects, "/a", 210)).toEqual({ key: "/c", after: true });
		expect(resolveProjectDropTarget(order, rects, "/c", -10)).toEqual({ key: "/a", after: false });
		expect(resolveProjectDropTarget(order, rects, "/a", 20)).toBeNull();

		const makeDrag = (patch: Partial<ProjectDrag>): ProjectDrag => ({
			enabled: true,
			dragging: null,
			ghost: null,
			target: null,
			onPointerDown: () => {},
			consumeSuppressedClick: () => false,
			...patch,
		});

		// Uses pointer events (`data-reorderable`) + a 1:1 portal ghost instead of HTML5 `draggable`.
		const treeSource = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectTree.tsx", import.meta.url)),
			"utf8",
		);
		expect(treeSource).toContain("project-drag-ghost");
		expect(treeSource).toContain("createPortal");
		const draggingHtml = render({ drag: makeDrag({ dragging: "/project" }) });
		expect(draggingHtml).toContain('data-dragging="true"');
		expect(draggingHtml).toContain('class="project-head" data-reorderable="true"');
		expect(draggingHtml).not.toContain('class="project-head" draggable');

		const targetHtml = render({ drag: makeDrag({ dragging: "/other", target: { key: "/project", after: true } }) });
		expect(targetHtml).toContain('data-drop="after"');

		// Selection mode and single-project trees disable reordering.
		const selectingHtml = render({ selecting: true, selection: [], drag: makeDrag({ enabled: true }) });
		expect(selectingHtml).not.toContain('data-reorderable="true"');
		const singleHtml = render({ drag: makeDrag({ enabled: false }) });
		expect(singleHtml).not.toContain('data-reorderable="true"');
	});

	it("keeps session delete enabled in error and stopped states", () => {
		const treeSource = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/sessions/components/ProjectTree.tsx", import.meta.url)),
			"utf8",
		);
		expect(treeSource).toContain("canMutateSessions(");

		const baseState = { runtimeMissing: false, deletingSessions: false, archivingSessions: false };
		expect(canMutateSessions({ ...baseState, status: "ready" })).toBe(true);
		expect(canMutateSessions({ ...baseState, status: "error" })).toBe(true);
		expect(canMutateSessions({ ...baseState, status: "stopped" })).toBe(true);
		expect(canMutateSessions({ ...baseState, status: "starting", runtimeMissing: true })).toBe(true);

		expect(canMutateSessions({ ...baseState, status: "starting" })).toBe(false);
		expect(canMutateSessions({ ...baseState, status: "stopping" })).toBe(false);
		expect(canMutateSessions({ ...baseState, status: "reconnecting" })).toBe(false);
		expect(canMutateSessions({ ...baseState, status: "ready", deletingSessions: true })).toBe(false);
		expect(canMutateSessions({ ...baseState, status: "error", deletingSessions: true })).toBe(false);
		expect(canMutateSessions({ ...baseState, status: "ready", archivingSessions: true })).toBe(false);
		expect(canMutateSessions({ ...baseState, status: "error", archivingSessions: true })).toBe(false);
	});
});
