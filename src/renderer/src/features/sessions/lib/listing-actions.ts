import type { LiveSession } from "@shared/protocol/types";

import type { StoreApi } from "../../../app/store-api";
import type { PiStore } from "../../../app/store-types";
import { withLiveRunning, withLiveSessions } from "./state-helpers";

async function liveSessions(): Promise<LiveSession[]> {
	try {
		if (window.pi.getLiveSessions) return await window.pi.getLiveSessions();
		const session = await window.pi.getLiveSession();
		return session ? [session] : [];
	} catch {
		return [];
	}
}

export function createListingActions({
	get,
	set,
}: StoreApi): Pick<PiStore, "refreshSessions" | "refreshWorkspaceSessions"> {
	// A project can move between the foreground and background while a read is pending.
	// Both refresh paths must agree on which request is newest for that project.
	const pending = new Map<string, symbol>();

	async function refresh(key: string) {
		const start = get();
		const foreground = key === start.activeWorkspaceKey;
		const cwd = foreground ? start.cwd : start.workspaces[key]?.cwd;
		if (!cwd) return;
		const request = Symbol();
		pending.set(key, request);
		try {
			const [listed, archivedSessions, live] = await Promise.all([
				window.pi.listSessions(cwd),
				window.pi.listArchivedSessions?.(cwd).catch(() => []) ?? [],
				foreground ? liveSessions() : undefined,
			]);
			if (pending.get(key) !== request || start.bootstrap !== get().bootstrap) return;
			const sessions = live ? withLiveSessions(listed, live, cwd) : listed;
			set((state) => {
				if (key === state.activeWorkspaceKey) {
					// A background read lacks the live rows included by the activation refresh.
					if (!live || state.cwd !== cwd) return state;
					return { sessions, archivedSessions, runningSessions: withLiveRunning(state.runningSessions, live) };
				}
				const view = state.workspaces[key];
				if (!view || view.cwd !== cwd) return state;
				return { workspaces: { ...state.workspaces, [key]: { ...view, sessions, archivedSessions } } };
			});
		} catch {
			// Listings are advisory. Keep the last usable snapshot on a failed read.
		} finally {
			if (pending.get(key) === request) pending.delete(key);
		}
	}

	return {
		refreshSessions: () => refresh(get().activeWorkspaceKey),
		refreshWorkspaceSessions: refresh,
	};
}
