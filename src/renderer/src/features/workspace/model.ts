import type { HarnessId } from "@shared/domain/harness";
import type { GitCommit, GitStatus, OpenWorkspace, SessionSummary } from "@shared/protocol/types";

/** Pure workspace tree helpers and the per-workspace view the store keeps. */
export * from "./lib/git-tree";

/**
 * What a workspace keeps while another one is on screen.
 *
 * The store mirrors the active workspace's fields flat, because most of the UI
 * reads one workspace at a time; the map here is what lets a switch restore the
 * listing, the archive view, and the open session of the folder being
 * brought back. Transcripts are not part of it: those live in the chat buffers,
 * which snapshot per session key.
 */
export interface WorkspaceView {
	/** Registry key, which is the folder's path in this app run. */
	key: string;
	cwd: string;
	/** Disambiguated folder name the switcher shows. */
	label: string;
	/** Session file this workspace was showing when it was left. */
	activePath?: string;
	activeHarness?: HarnessId;
	/** The untouched new session this workspace reserved, if any. */
	blankSessionPath?: string;
	sessions: SessionSummary[];
	archivedSessions: SessionSummary[];
	archiveOpen: boolean;
	selection: string[] | null;
	selectionAnchor: string | null;
	gitStatus: GitStatus | null;
	gitUnavailable: boolean;
	gitCommits: GitCommit[];
	gitCommitsHasMore: boolean;
}

/** A view for a folder just opened, before anything about it has been read. */
export function emptyWorkspaceView(
	entry: Pick<OpenWorkspace, "key" | "cwd" | "label">,
	sessions: SessionSummary[] = [],
	archivedSessions: SessionSummary[] = [],
): WorkspaceView {
	return {
		key: entry.key,
		cwd: entry.cwd,
		label: entry.label,
		sessions,
		archivedSessions,
		archiveOpen: false,
		selection: null,
		selectionAnchor: null,
		gitStatus: null,
		gitUnavailable: false,
		gitCommits: [],
		gitCommitsHasMore: false,
	};
}

/** The open folder a path names, for answers that carry only a cwd. */
export function keyForCwd(views: Record<string, WorkspaceView>, cwd: string): string | undefined {
	return Object.keys(views).find((key) => views[key]?.cwd === cwd);
}

/**
 * Moves one open workspace before or after another in the rail order.
 *
 * Unknown keys or a drop onto the item's own slot return the existing order so
 * callers can skip both state writes and persistence on a no-op drop.
 */
export function moveWorkspaceOrder(order: readonly string[], from: string, to: string, after = false): string[] {
	if (from === to || !order.includes(from) || !order.includes(to)) return [...order];
	const without = order.filter((key) => key !== from);
	const at = without.indexOf(to);
	if (at < 0) return [...order];
	without.splice(after ? at + 1 : at, 0, from);
	return without;
}
