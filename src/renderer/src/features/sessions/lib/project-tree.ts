/**
 * The rail as a tree: every open project, with its own sessions beneath it.
 *
 * The store keeps the active folder flat and every other folder as a snapshot
 * in `workspaces` (see WorkspaceView). This picks the authoritative listing for
 * each one so a row is read from the same place whichever project it belongs
 * to, and keeps the picker's order: a project does not jump when it settles.
 */
import type { PiStatus, SessionSummary } from "@shared/protocol/types";

import type { WorkspaceView } from "../../workspace/model";
import { sessionFamilyRows } from "./session-groups";

export interface ProjectListing {
	key: string;
	cwd: string;
	label: string;
	/** True for the folder the main column is showing right now. */
	active: boolean;
	sessions: readonly SessionSummary[];
	archivedSessions: readonly SessionSummary[];
}

interface ProjectTreeSource {
	workspaceOrder: readonly string[];
	workspaces: Record<string, WorkspaceView | undefined>;
	activeWorkspaceKey: string;
	/** The active folder's live listing, which also folds in its unsaved processes. */
	sessions: readonly SessionSummary[];
	archivedSessions: readonly SessionSummary[];
}

/** What the tree shows: either list, and which of the two is on screen. */
interface ProjectTreeSelection extends ProjectTreeSource {
	archiveOpen: boolean;
}

export function projectListings(source: ProjectTreeSource): ProjectListing[] {
	const listings: ProjectListing[] = [];
	for (const key of source.workspaceOrder) {
		const view = source.workspaces[key];
		if (!view) continue;
		const active = key === source.activeWorkspaceKey;
		listings.push({
			key,
			cwd: view.cwd,
			label: view.label,
			active,
			// Keep the existing array references so untouched background projects do
			// not invalidate their `sessionFamilyRows` memo when the active project updates.
			sessions: active ? source.sessions : view.sessions,
			archivedSessions: active ? source.archivedSessions : view.archivedSessions,
		});
	}
	return listings;
}

/**
 * Every row the tree can select, in the order it paints them.
 *
 * The rail is one list of every open project, so a batch is not scoped to the
 * folder on screen: select-all and shift-click walk the whole tree, folder after
 * folder, and within a folder in the same family order the rows are painted in.
 * A store with no registry yet (a bare listing, an older bridge) falls back to
 * the flat one, so the control still addresses the only list it has.
 */
export function selectableSessionPaths(source: ProjectTreeSelection, pinned: readonly string[] = []): string[] {
	const rowsOf = (listed: readonly SessionSummary[]): string[] =>
		sessionFamilyRows([...listed], pinned).map((row) => row.session.path);
	const listings = projectListings(source);
	if (listings.length === 0) return rowsOf(source.archiveOpen ? source.archivedSessions : source.sessions);
	return listings.flatMap((listing) => rowsOf(source.archiveOpen ? listing.archivedSessions : listing.sessions));
}

/**
 * Archive, restore and delete touch local session files and indexes directly,
 * so they stay usable offline and after a failed or stopped session open.
 */
export function canMutateSessions(state: {
	status: PiStatus;
	runtimeMissing: boolean;
	deletingSessions: boolean;
	archivingSessions: boolean;
}): boolean {
	return (
		(state.status === "ready" || state.status === "error" || state.status === "stopped" || state.runtimeMissing) &&
		!state.deletingSessions &&
		!state.archivingSessions
	);
}
