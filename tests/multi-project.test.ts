/**
 * Multi-project work.
 *
 * One person runs several projects at once, so a conversation is no longer the
 * only thing on screen: split panes are columns of their own, each with the
 * project it runs in, and the rail keeps every project's folder on screen. These
 * tests pin those promises.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OpenWorkspace, PiStatusPayload, SessionSummary } from "../src/shared/protocol/types";
import { sessionState } from "./helpers/session";
import { usePiStore } from "../src/renderer/src/app/store";
import { emptyWorkspaceView } from "../src/renderer/src/features/workspace/model";
import { projectListings, selectableSessionPaths } from "../src/renderer/src/features/sessions/lib/project-tree";
import { ProjectGroup } from "../src/renderer/src/features/sessions/components/ProjectGroup";

function summary(cwd: string, path: string): SessionSummary {
	return {
		path,
		id: path,
		cwd,
		name: path,
		created: "2025-01-01T00:00:00.000Z",
		modified: "2025-01-01T00:00:00.000Z",
		messageCount: 3,
		firstMessage: "hello",
	};
}

const alpha = summary("/w-a", "/w-a/a1.jsonl");
const beta = summary("/w-b", "/w-b/b1.jsonl");
const alphaTwo = summary("/w-a", "/w-a/a2.jsonl");

const bridge = {
	readSessionMessages: vi.fn(),
	openBackground: vi.fn(),
	newSession: vi.fn(),
	retainSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	listSessions: vi.fn(),
	listArchivedSessions: vi.fn(),
	closeWorkspace: vi.fn(),
	renameSession: vi.fn(),
	deleteSessions: vi.fn(),
	switchSession: vi.fn(),
	start: vi.fn(),
	getProjectTrust: vi.fn(),
	notify: vi.fn(),
};

function open(key: string): OpenWorkspace {
	return { key, cwd: key, label: key === "/w-a" ? "alpha" : "beta" };
}

function ready(path: string, key: string, cwd: string, patch: Partial<PiStatusPayload> = {}): PiStatusPayload {
	return { status: "ready", cwd, sessionKey: key, sessionPath: path, state: sessionState(path), ...patch };
}

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.readSessionMessages.mockResolvedValue([]);
	bridge.retainSessions.mockResolvedValue(undefined);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getMessages.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.listSessions.mockResolvedValue([]);
	bridge.listArchivedSessions.mockResolvedValue([]);
	bridge.getProjectTrust.mockResolvedValue(null);
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };

	const views = {
		"/w-a": { ...emptyWorkspaceView(open("/w-a"), [alpha, alphaTwo]), activePath: alpha.path },
		"/w-b": { ...emptyWorkspaceView(open("/w-b"), [beta]), activePath: beta.path },
	};
	usePiStore.setState({
		cwd: "/w-a",
		activeWorkspaceKey: "/w-a",
		workspaceOrder: ["/w-a", "/w-b"],
		workspaces: views,
		sessions: [alpha, alphaTwo],
		activePath: alpha.path,
		activeSessionKey: "k-a",
		status: "ready",
		session: sessionState(alpha.path),
		items: [],
		tools: {},
		streaming: null,
		queue: { steering: [], followUp: [] },
		queueImages: { steering: [], followUp: [] },
		extraPanes: [],
		splitOrder: [],
		notices: [],
		runningSessions: {},
		finishedSessions: {},
		sessionRates: {},
		blankSessionPath: undefined,
		archiveOpen: false,
		selection: null,
		selectionAnchor: null,
		opening: null,
	});
});

describe("a pane of another project", () => {
	it("opens the session in its own folder without moving the active one", async () => {
		bridge.openBackground.mockResolvedValue(ready(beta.path, "k-b", "/w-b"));

		await usePiStore.getState().addSplitPane(beta.path, "/w-b");

		expect(bridge.openBackground).toHaveBeenCalledWith(beta.path, "/w-b");
		const state = usePiStore.getState();
		expect(state.activePath).toBe(alpha.path);
		expect(state.activeWorkspaceKey).toBe("/w-a");
		const pane = state.extraPanes[0]!;
		expect(pane.path).toBe(beta.path);
		expect(pane.cwd).toBe("/w-b");
		expect(pane.workspaceKey).toBe("/w-b");
		expect(bridge.retainSessions).toHaveBeenLastCalledWith(["k-b"]);
	});

	it("moves the view to that project when the pane is promoted, keeping the old column", async () => {
		bridge.openBackground.mockResolvedValue(ready(beta.path, "k-b", "/w-b"));
		await usePiStore.getState().addSplitPane(beta.path, "/w-b");
		bridge.switchSession.mockResolvedValue(ready(beta.path, "k-b", "/w-b"));
		bridge.getState.mockResolvedValue(sessionState(beta.path));
		bridge.listSessions.mockResolvedValue([beta]);

		await usePiStore.getState().focusSplitPane(beta.path);

		expect(bridge.switchSession).toHaveBeenCalledWith(beta.path, "/w-b");
		const state = usePiStore.getState();
		expect(state.activePath).toBe(beta.path);
		expect(state.activeWorkspaceKey).toBe("/w-b");
		expect(state.cwd).toBe("/w-b");
		// The conversation that was on screen stays visible as a column of its own.
		expect(state.extraPanes.map((pane) => pane.path)).toEqual([alpha.path]);
		expect(state.extraPanes[0]!.workspaceKey).toBe("/w-a");
		// The promoted column keeps its cell; focusing never reshuffles the grid.
		expect(state.splitOrder).toEqual([alpha.path, beta.path]);
	});
});

describe("switching projects", () => {
	it("keeps the panes of the folder being left", async () => {
		bridge.openBackground.mockResolvedValue(ready(alphaTwo.path, "k-a2", "/w-a"));
		await usePiStore.getState().addSplitPane(alphaTwo.path);
		bridge.start.mockResolvedValue(ready(beta.path, "k-b", "/w-b"));
		bridge.listSessions.mockResolvedValue([beta]);

		await usePiStore.getState().focusWorkspace("/w-b");

		const state = usePiStore.getState();
		expect(state.activeWorkspaceKey).toBe("/w-b");
		expect(state.activePath).toBe(beta.path);
		// A pane runs on its own process; dropping it on a workspace switch used to
		// throw away exactly the work a multi-project day opened it to watch.
		expect(state.extraPanes.map((pane) => pane.path)).toEqual([alphaTwo.path]);
		expect(state.splitOrder).toEqual([beta.path, alphaTwo.path]);
	});

	it("drops the panes of a project that is closed", async () => {
		bridge.openBackground.mockResolvedValue(ready(beta.path, "k-b", "/w-b"));
		await usePiStore.getState().addSplitPane(beta.path, "/w-b");
		bridge.closeWorkspace.mockResolvedValue([open("/w-a")]);

		await usePiStore.getState().closeWorkspace("/w-b");

		expect(usePiStore.getState().extraPanes).toEqual([]);
		// The column on screen stays; only the closed project's cell leaves.
		expect(usePiStore.getState().splitOrder).toEqual([alpha.path]);
		expect(bridge.retainSessions).toHaveBeenLastCalledWith([]);
	});
});

describe("the project tree", () => {
	it("keeps one listing per project in picker order", () => {
		const listings = projectListings(usePiStore.getState());

		expect(listings.map((listing) => listing.key)).toEqual(["/w-a", "/w-b"]);
		expect(listings[0]).toMatchObject({ label: "alpha", active: true });
		expect(listings[0].sessions.map((entry) => entry.path)).toEqual([alpha.path, alphaTwo.path]);
		expect(listings[1]).toMatchObject({ label: "beta", active: false });
		expect(listings[1].sessions.map((entry) => entry.path)).toEqual([beta.path]);
	});

	it("walks every project for a batch, in the order the tree paints it", () => {
		// The rail is one list of every open folder, so select-all and shift-click
		// cover all of them. Scoping the walk to the folder on screen left "select
		// all" marking twelve rows on screen while the count and the marks said
		// otherwise for every other project.
		expect(selectableSessionPaths(usePiStore.getState())).toEqual([alpha.path, alphaTwo.path, beta.path]);

		// A batch from the tree really marks every project's rows, not just the open
		// folder's.
		usePiStore.getState().beginSelection();
		usePiStore.getState().selectAllSessions();
		expect(usePiStore.getState().selection).toEqual([alpha.path, alphaTwo.path, beta.path]);

		// Shift-click spans the same tree order across the folder boundary.
		usePiStore.getState().beginSelection(alphaTwo.path);
		usePiStore.getState().toggleSelection(beta.path, { range: true });
		expect(usePiStore.getState().selection).toEqual([alphaTwo.path, beta.path]);
	});

	it("reads the active project from the flat listing, background ones from their view", () => {
		// A background project's rows come from its own snapshot. The active folder's
		// come from the flat list, which is also where a live process with no file
		// yet is folded in; reading the view instead would drop that row.
		usePiStore.setState({
			sessions: [alpha],
			workspaces: {
				...usePiStore.getState().workspaces,
				"/w-b": { ...usePiStore.getState().workspaces["/w-b"]!, sessions: [beta, alphaTwo] },
			},
		});

		const listings = projectListings(usePiStore.getState());

		expect(listings[0].sessions).toEqual([alpha]);
		expect(listings[1].sessions.map((entry) => entry.path)).toEqual([beta.path, alphaTwo.path]);
	});

	it("opens a row of another project by moving the view there with its folder", async () => {
		bridge.switchSession.mockResolvedValue(ready(beta.path, "k-b", "/w-b"));

		await usePiStore.getState().openWorkspaceSession("/w-b", beta.path);

		// The open carries the row's project: without it main would switch inside the
		// folder on screen and never find the session.
		expect(bridge.switchSession).toHaveBeenCalledWith(beta.path, "/w-b");
		expect(usePiStore.getState().activeWorkspaceKey).toBe("/w-b");
		expect(usePiStore.getState().activePath).toBe(beta.path);
	});

	it("leaves the archived view when a live row of another project opens", async () => {
		// A folder can be left showing its archive. Opening a live row there must
		// come back to live rows, or the session it just opened is not in the list.
		bridge.switchSession.mockResolvedValue(ready(beta.path, "k-b", "/w-b"));
		usePiStore.setState({
			archiveOpen: true,
			workspaces: {
				...usePiStore.getState().workspaces,
				"/w-b": { ...usePiStore.getState().workspaces["/w-b"]!, archiveOpen: true },
			},
		});

		await usePiStore.getState().openWorkspaceSession("/w-b", beta.path);

		expect(usePiStore.getState().archiveOpen).toBe(false);
	});

	it("starts a session in another project from its folder row", async () => {
		bridge.newSession.mockResolvedValue(ready("/w-b/new.jsonl", "k-new", "/w-b"));

		await usePiStore.getState().newSession({ cwd: "/w-b" });

		// The new session boots in that folder and the view follows it, without
		// opening the project's previous conversation first.
		expect(bridge.newSession).toHaveBeenCalledWith("/w-b");
		expect(bridge.switchSession).not.toHaveBeenCalled();
		expect(usePiStore.getState().activeWorkspaceKey).toBe("/w-b");
		expect(usePiStore.getState().activePath).toBe("/w-b/new.jsonl");
	});

	it("renames a row of another project against its own listing", async () => {
		bridge.renameSession.mockResolvedValue(undefined);

		await usePiStore.getState().renameSession(beta.path, "renamed", "/w-b");

		expect(bridge.renameSession).toHaveBeenCalledWith(beta.path, "renamed");
		expect(bridge.listSessions).toHaveBeenCalledWith("/w-b");
	});

	it("refreshes every project a batch touched", async () => {
		bridge.deleteSessions.mockResolvedValue({
			deleted: [beta.path],
			failed: [],
			movedToTrash: 0,
			permanentlyDeleted: 1,
		});

		await usePiStore.getState().deleteSessions([beta.path]);

		// The row is gone from beta's snapshot too, so its group does not keep a
		// deleted session painted until the next switch.
		expect(bridge.listSessions).toHaveBeenCalledWith("/w-b");
	});

	it("re-reads background archives when the archived view opens", async () => {
		usePiStore.getState().openArchive();

		await vi.waitFor(() => expect(bridge.listSessions).toHaveBeenCalledWith("/w-b"));
		expect(usePiStore.getState().archiveOpen).toBe(true);
	});
});

describe("a project folder's markup", () => {
	it("paints the folder row with its own sessions underneath", () => {
		const html = renderToStaticMarkup(
			createElement(ProjectGroup, {
				listing: {
					key: "/w-a",
					cwd: "/w-a",
					label: "alpha",
					active: true,
					sessions: [alpha, alphaTwo],
					archivedSessions: [],
				},
				activePath: alpha.path,
				activeTitle: "alpha title",
				running: { [alpha.path]: true },
				finished: {},
				rates: { [alpha.path]: 12 },
				selection: null,
				selecting: false,
				archiveOpen: false,
				ready: true,
				expanded: true,
				onToggleExpanded: () => undefined,
				canClose: true,
			}),
		);

		// The folder row marks the active project and both of its rows are painted,
		// so a project's conversations live under its own name.
		expect(html).toContain('class="project-group"');
		expect(html).toContain('data-active="true"');
		expect(html).toContain("alpha");
		expect(html).toContain(alpha.path);
		expect(html).toContain(alphaTwo.path);
		expect(html.match(/class="session-row"/g)).toHaveLength(2);
	});

	it("paints a folded project as its folder row only", () => {
		const html = renderToStaticMarkup(
			createElement(ProjectGroup, {
				listing: {
					key: "/w-b",
					cwd: "/w-b",
					label: "beta",
					active: false,
					sessions: [beta],
					archivedSessions: [],
				},
				activeTitle: "",
				running: {},
				finished: {},
				rates: {},
				selection: null,
				selecting: false,
				archiveOpen: false,
				ready: true,
				expanded: false,
				onToggleExpanded: () => undefined,
				canClose: false,
			}),
		);

		// The body is still mounted so it can animate open; it is inert, and the
		// grid row is at 0fr, so its rows are neither painted nor reachable.
		expect(html).toContain("beta");
		expect(html).toContain('data-expanded="false"');
		expect(html).toMatch(/class="project-body" inert=""/);
		expect(html).not.toContain('aria-label="Close beta"');
	});

	it("folds the sessions past the first five until expanded", () => {
		const many = Array.from({ length: 7 }, (_, index) => summary("/w-a", `/w-a/s${index}.jsonl`));
		const html = renderToStaticMarkup(
			createElement(ProjectGroup, {
				listing: { key: "/w-a", cwd: "/w-a", label: "alpha", active: true, sessions: many, archivedSessions: [] },
				activeTitle: "",
				running: {},
				finished: {},
				rates: {},
				selection: null,
				selecting: false,
				archiveOpen: false,
				ready: true,
				expanded: true,
				onToggleExpanded: () => undefined,
				canClose: false,
			}),
		);

		// Five families paint and the rest waits behind one control that names its
		// own count, so a long project never floods the rail.
		expect(html.match(/class="session-row"/g)).toHaveLength(5);
		expect(html).toContain("展开其余 2 个");
		expect(html).toContain('class="session-more"');
		expect(html).toContain("/w-a/s4.jsonl");
		expect(html).not.toContain("/w-a/s5.jsonl");
	});

	it("paints a pinned session above the others with its mark", () => {
		const many = Array.from({ length: 7 }, (_, index) => summary("/w-a", `/w-a/s${index}.jsonl`));
		const pinnedPath = "/w-a/s6.jsonl";
		const html = renderToStaticMarkup(
			createElement(ProjectGroup, {
				listing: { key: "/w-a", cwd: "/w-a", label: "alpha", active: true, sessions: many, archivedSessions: [] },
				activeTitle: "",
				running: {},
				finished: {},
				rates: {},
				selection: null,
				selecting: false,
				archiveOpen: false,
				ready: true,
				expanded: true,
				onToggleExpanded: () => undefined,
				canClose: false,
				pinnedSessions: [pinnedPath],
			}),
		);

		// The pinned row rides at the top of the folder — ahead of the newer
		// sessions — and carries the pin mark that explains the unusual order.
		expect(html.indexOf(pinnedPath)).toBeLessThan(html.indexOf("/w-a/s0.jsonl"));
		expect(html.indexOf("/w-a/s0.jsonl")).toBeGreaterThan(-1);
		expect(html).toContain("session-pin-mark");
		// Pinning also keeps the row inside the visible five, so a pinned session
		// never hides behind its own group's fold.
		expect(html.match(/class="session-row"/g)).toHaveLength(5);
	});

	it("marks rows of a background project while selecting", () => {
		// The tree paints every project at once, so a batch marks all of them: the
		// group used to paint the selection only for the folder on screen, which left
		// every other project's rows looking unselected and unclickable.
		const html = renderToStaticMarkup(
			createElement(ProjectGroup, {
				listing: { key: "/w-b", cwd: "/w-b", label: "beta", active: false, sessions: [beta], archivedSessions: [] },
				activeTitle: "",
				running: {},
				finished: {},
				rates: {},
				selection: [beta.path],
				selecting: true,
				archiveOpen: false,
				ready: true,
				expanded: true,
				onToggleExpanded: () => undefined,
				canClose: false,
			}),
		);

		expect(html).toContain("selection-mark");
		expect(html).toContain('data-selected="true"');
		expect(html).not.toContain("row-menu");
	});

	it("unfolds the whole folder while a batch is being marked", () => {
		// A marked row that stays folded away cannot be unchecked, and "select all"
		// would act on rows the user never saw. Selection mode opens every folder.
		const many = Array.from({ length: 7 }, (_, index) => summary("/w-a", `/w-a/s${index}.jsonl`));
		const html = renderToStaticMarkup(
			createElement(ProjectGroup, {
				listing: { key: "/w-a", cwd: "/w-a", label: "alpha", active: true, sessions: many, archivedSessions: [] },
				activeTitle: "",
				running: {},
				finished: {},
				rates: {},
				selection: [],
				selecting: true,
				archiveOpen: false,
				ready: true,
				expanded: false,
				onToggleExpanded: () => undefined,
				canClose: false,
			}),
		);

		expect(html.match(/class="session-row"/g)).toHaveLength(7);
		expect(html).not.toContain('inert=""');
		expect(html).not.toContain("session-more");
	});
});
