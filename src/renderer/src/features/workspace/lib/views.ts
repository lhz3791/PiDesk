/**
 * The bridge between the flat store and its per-workspace map.
 *
 * Most of the UI reads the workspace on screen through flat fields (`sessions`,
 * `gitStatus`, `gitCommits`, …). These helpers save those fields into the view
 * being left and restore them when a workspace comes back, so a switch costs one
 * copy instead of a second copy of every component's state.
 */
import type { OpenWorkspace, SessionSummary } from "@shared/protocol/types";

import type { PiStore } from "../../../app/store-types";
import { emptyWorkspaceView, type WorkspaceView } from "../model";

/** The flat fields a workspace owns while it is the one on screen. */
type WorkspaceFields = Pick<
	PiStore,
	| "sessions"
	| "archivedSessions"
	| "archiveOpen"
	| "selection"
	| "selectionAnchor"
	| "gitStatus"
	| "gitUnavailable"
	| "gitCommits"
	| "gitCommitsHasMore"
	| "blankSessionPath"
>;

/** Reads the fields of the workspace on screen. */
function viewFields(state: PiStore): WorkspaceFields {
	return {
		sessions: state.sessions,
		archivedSessions: state.archivedSessions,
		archiveOpen: state.archiveOpen,
		selection: state.selection,
		selectionAnchor: state.selectionAnchor,
		gitStatus: state.gitStatus,
		gitUnavailable: state.gitUnavailable,
		gitCommits: state.gitCommits,
		gitCommitsHasMore: state.gitCommitsHasMore,
		blankSessionPath: state.blankSessionPath,
	};
}

/** The same fields as a patch, for the workspace being brought back. */
export function fieldsOf(view: WorkspaceView): WorkspaceFields {
	return {
		sessions: view.sessions,
		archivedSessions: view.archivedSessions,
		archiveOpen: view.archiveOpen,
		selection: view.selection,
		selectionAnchor: view.selectionAnchor,
		gitStatus: view.gitStatus,
		gitUnavailable: view.gitUnavailable,
		gitCommits: view.gitCommits,
		gitCommitsHasMore: view.gitCommitsHasMore,
		blankSessionPath: view.blankSessionPath,
	};
}

/** The workspace on screen as a view, ready to be put back later. */
export function captureView(state: PiStore): WorkspaceView | undefined {
	const view = state.workspaces[state.activeWorkspaceKey];
	if (!view) return undefined;
	return { ...view, ...viewFields(state), activePath: state.activePath, activeHarness: state.activeHarness };
}

/** A view map for a bootstrap; nothing of the previous host survives. */
export function viewsOf(
	list: readonly OpenWorkspace[],
	activeKey: string,
	sessions: SessionSummary[],
	archivedSessions: SessionSummary[],
): Record<string, WorkspaceView> {
	const views: Record<string, WorkspaceView> = {};
	for (const entry of list) {
		const active = entry.key === activeKey;
		views[entry.key] = emptyWorkspaceView(entry, active ? sessions : [], active ? archivedSessions : []);
	}
	return views;
}

/**
 * Adds and drops views to match a registry listing, keeping survivors' state.
 *
 * The main process owns the order: a folder that is already open keeps its slot,
 * so reopening the one on screen never reshuffles the switcher.
 */
export function mergeWorkspaceList(
	views: Record<string, WorkspaceView>,
	list: readonly OpenWorkspace[],
): { views: Record<string, WorkspaceView>; order: string[] } {
	const next = { ...views };
	const order = list.map((entry) => entry.key);
	for (const entry of list) {
		const current = next[entry.key];
		// A survivor keeps its session state but follows the registry's label: two
		// folders that share a basename are disambiguated when the second opens.
		next[entry.key] = current ? { ...current, cwd: entry.cwd, label: entry.label } : emptyWorkspaceView(entry);
	}
	const open = new Set(order);
	for (const key of Object.keys(next)) if (!open.has(key)) delete next[key];
	return { views: next, order };
}
