import { harnessOfSession } from "@shared/domain/harness";
import type { LiveSession, SessionSummary } from "@shared/protocol/types";

import { useUiStore } from "../../../app/settings-store";
import type { StoreApi } from "../../../app/store-api";
import type { PiStore } from "../../../app/store-types";
import { t, type MessageKey } from "../../../i18n";
import { lastPathSegment } from "../../../shared/lib/path";
import { selectableSessionPaths } from "./project-tree";

/** Folds this folder's processes that have no file entry yet into its listing. */
export function withLiveSessions(listed: SessionSummary[], live: LiveSession[], cwd: string): SessionSummary[] {
	const known = new Set(listed.map((entry) => entry.path));
	const now = new Date().toISOString();
	const extra: SessionSummary[] = [];
	for (const session of live) {
		if (!session.sessionFile || known.has(session.sessionFile)) continue;
		if (session.cwd !== cwd) continue;
		if (session.messageCount === 0) continue;
		known.add(session.sessionFile);
		extra.push({
			path: session.sessionFile,
			id: session.sessionId,
			cwd: session.cwd,
			name: session.sessionName,
			created: now,
			modified: now,
			messageCount: session.messageCount,
			firstMessage: "",
			...(session.harnessId ? { harnessId: session.harnessId } : {}),
		});
	}
	return [...extra, ...listed];
}

/** The running dots a bootstrap implies. */
export function runningSessionsFrom(paths: string[] | undefined): Record<string, boolean> {
	const running: Record<string, boolean> = {};
	for (const path of paths ?? []) if (path) running[path] = true;
	return running;
}

/** Adds the sessions a live listing reports as streaming. */
export function withLiveRunning(running: Record<string, boolean>, live: LiveSession[]): Record<string, boolean> {
	let next = running;
	for (const session of live) {
		const path = session.sessionFile;
		if (!path || !session.isStreaming || next[path]) continue;
		if (next === running) next = { ...running };
		next[path] = true;
	}
	return next;
}

/** Drops the completion mark of a row an open just acknowledged. */
export function withoutFinished(
	finishedSessions: Record<string, boolean>,
	path: string | undefined,
): Record<string, boolean> {
	if (!path || !finishedSessions[path]) return finishedSessions;
	const next = { ...finishedSessions };
	delete next[path];
	return next;
}

function visibleSessions(state: Pick<PiStore, "archiveOpen" | "sessions" | "archivedSessions">): SessionSummary[] {
	return state.archiveOpen ? state.archivedSessions : state.sessions;
}

/** The paths a batch can address: every open project's rows, in paint order. */
export function selectableSessions(state: PiStore): string[] {
	const pinned = useUiStore.getState().pinnedSessions;
	const paths = selectableSessionPaths(state, pinned);
	return paths.length > 0 ? paths : visibleSessions(state).map((entry) => entry.path);
}

/** The projects a batch of paths belongs to. */
export function projectKeysFor(state: PiStore, paths: readonly string[]): string[] {
	const wanted = new Set(paths);
	const keys = new Set<string>();
	for (const [key, view] of Object.entries(state.workspaces)) {
		if (!view) continue;
		const listed =
			key === state.activeWorkspaceKey
				? [...state.sessions, ...state.archivedSessions]
				: [...view.sessions, ...view.archivedSessions];
		if (listed.some((entry) => wanted.has(entry.path))) keys.add(key);
	}
	return [...keys];
}

/** Re-reads the listings of the projects a batch touched, except the active one. */
export async function refreshProjectListings(get: () => PiStore, keys: readonly string[]): Promise<void> {
	const active = get().activeWorkspaceKey;
	await Promise.all(keys.filter((key) => key !== active).map((key) => get().refreshWorkspaceSessions(key)));
}

/** Reports the paths of a batch the main process could not take. */
export function reportMoveFailures(
	failed: { path: string; error: string }[],
	key: MessageKey,
	pushNotice: PiStore["pushNotice"],
): void {
	for (const failure of failed) {
		pushNotice("error", t(key, { name: lastPathSegment(failure.path) }), failure.error);
	}
}

/** Selection after a batch: failed rows stay marked; otherwise selection ends. */
export function selectionAfterBatch(
	state: PiStore,
	taken: ReadonlySet<string>,
): Pick<PiStore, "selection" | "selectionAnchor"> {
	const remaining = state.selection?.filter((path) => !taken.has(path)) ?? null;
	return {
		selection: remaining && remaining.length > 0 ? remaining : null,
		selectionAnchor: null,
	};
}

/** Drops the run marks and measured speed of sessions the batch removed. */
export function withoutSessionActivity(
	state: PiStore,
	taken: ReadonlySet<string>,
): Pick<PiStore, "finishedSessions" | "sessionRates"> {
	const finishedSessions = { ...state.finishedSessions };
	const sessionRates = { ...state.sessionRates };
	for (const path of taken) {
		delete finishedSessions[path];
		delete sessionRates[path];
	}
	return { finishedSessions, sessionRates };
}

/** Closes the active session before a batch deletes or archives its file. */
export async function closeOpenSessionInBatch(api: StoreApi, paths: readonly string[]): Promise<boolean> {
	const store = api.get();
	const active = store.activePath;
	if (!active || !paths.includes(active)) return false;
	const blank = store.blankSessionPath;
	if (!blank || paths.includes(blank) || harnessOfSession({ path: blank }) !== store.activeHarness) {
		await store.newSession({ force: true });
		return true;
	}
	await store.newSession();
	if (api.get().activePath !== blank) await store.newSession({ force: true });
	return true;
}
