import type { FilePreview } from "@shared/protocol/types";

import type { PiStore } from "../../../app/store-types";

export type ExternalFileChange = { kind: "modified"; current: FilePreview } | { kind: "deleted" };

export type DiskReconcileAction =
	| { action: "noop" }
	| { action: "updatePreview"; preview: FilePreview }
	| { action: "syncCleanEditor"; preview: FilePreview }
	| { action: "exitCleanEditor"; preview: FilePreview }
	| { action: "markConflict"; change: ExternalFileChange }
	| { action: "clearConflict" };

export function isSamePreview(a: FilePreview | null, b: FilePreview): boolean {
	if (!a || a.kind !== b.kind || a.size !== b.size) return false;
	if (a.kind === "text" && b.kind === "text") {
		if (a.truncated !== b.truncated) return false;
		if (a.rev && b.rev) return a.rev === b.rev;
		return a.content === b.content;
	}
	if ((a.kind === "image" && b.kind === "image") || (a.kind === "audio" && b.kind === "audio")) {
		return a.dataUrl === b.dataUrl;
	}
	return true;
}

/**
 * Decides how a fresh disk read should reconcile with the current viewer/editor state.
 * Never clobbers a dirty draft; automatically refreshes clean views and clean editors.
 */
export function reconcileDiskUpdate({
	editing,
	dirty,
	currentPreview,
	diskPreview,
	hasConflict,
}: {
	editing: boolean;
	dirty: boolean;
	currentPreview: FilePreview | null;
	diskPreview: FilePreview;
	hasConflict: boolean;
}): DiskReconcileAction {
	if (isSamePreview(currentPreview, diskPreview)) {
		return hasConflict ? { action: "clearConflict" } : { action: "noop" };
	}
	if (!editing) {
		return { action: "updatePreview", preview: diskPreview };
	}
	if (!dirty) {
		if (diskPreview.kind === "text" && !diskPreview.truncated) {
			return { action: "syncCleanEditor", preview: diskPreview };
		}
		return { action: "exitCleanEditor", preview: diskPreview };
	}
	return { action: "markConflict", change: { kind: "modified", current: diskPreview } };
}

/** True when any agent run is active in the current workspace. */
export function isWorkspaceAgentActive(state: Pick<PiStore, "session" | "sessions" | "runningSessions">): boolean {
	if (state.session?.isStreaming || state.session?.isCompacting) return true;
	return state.sessions.some((entry) => Boolean(state.runningSessions[entry.path]));
}
