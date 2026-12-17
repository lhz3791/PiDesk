import { errorMessage } from "@shared/domain/errors";

import { useUiStore } from "../../app/settings-store";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { beginPreviewRead, isPreviewReadCurrent } from "../../app/preview-sequence";
import { t } from "../../i18n";
import { itemsFromMessages, toolsFromMessages } from "../chat/model";
import {
	closeOpenSessionInBatch,
	projectKeysFor,
	refreshProjectListings,
	reportMoveFailures,
	runningSessionsFrom,
	selectableSessions,
	selectionAfterBatch,
	withLiveRunning,
	withLiveSessions,
	withoutFinished,
	withoutSessionActivity,
} from "./lib/state-helpers";

export { runningSessionsFrom, withLiveRunning, withoutFinished };

interface SessionActivity {
	markSessionUsed(path: string | undefined): void;
	forgetSessionPath(path: string): void;
}

/** Session listing, selection, archive/restore/delete and the archived preview. */
export function createSessionActions(
	api: StoreApi,
	activity: SessionActivity,
): Pick<
	PiStore,
	| "refreshSessions"
	| "beginSelection"
	| "toggleSelection"
	| "selectAllSessions"
	| "cancelSelection"
	| "deleteSelected"
	| "deleteOne"
	| "archiveSelected"
	| "archiveOne"
	| "archiveSessions"
	| "openArchive"
	| "closeArchive"
	| "restoreOne"
	| "restoreSelected"
	| "restoreSessions"
	| "deleteSessions"
	| "renameSession"
	| "previewSession"
	| "closeSessionPreview"
> {
	const { get, set } = api;
	return {
		async refreshSessions() {
			const cwd = get().cwd;
			if (!cwd) return;
			try {
				const [listed, archived, live] = await Promise.all([
					window.pi.listSessions(cwd),
					// Archived sessions are listed alongside, so toggling the archive view
					// never waits for a second round trip. Older test bridges only expose the
					// live listing, so its own accessor is guarded the same way as below.
					window.pi.listArchivedSessions ? window.pi.listArchivedSessions(cwd).catch(() => []) : Promise.resolve([]),
					// Every running process owns a session, including the empty new ones
					// that pi has not written to disk. Older test bridges only expose the
					// singular accessor, so fall back to it.
					window.pi.getLiveSessions
						? window.pi.getLiveSessions().catch(() => [])
						: window.pi
								.getLiveSession()
								.then((session) => (session ? [session] : []))
								.catch(() => []),
				]);
				set((state) => ({
					sessions: withLiveSessions(listed, live, cwd),
					archivedSessions: archived,
					// A live listing is the other source of running dots next to the event
					// stream: a run that started before this view listened (a reload, a
					// reattach to a draining app) only shows up here.
					runningSessions: withLiveRunning(state.runningSessions, live),
				}));
			} catch {
				// Session listing is advisory.
			}
		},

		beginSelection(path) {
			// Selection addresses the visible tab, so switching tabs ends it (see
			// `openArchive` and `closeArchive`) instead of remapping the marked paths.
			set({ selection: path ? [path] : [], selectionAnchor: path ?? null });
		},

		toggleSelection(path, options) {
			const state = get();
			const current = state.selection;
			if (current === null) {
				set({ selection: [path], selectionAnchor: path });
				return;
			}

			// Shift-click extends from the anchor across the visible order.
			if (options?.range && state.selectionAnchor) {
				const order = selectableSessions(state);
				const from = order.indexOf(state.selectionAnchor);
				const to = order.indexOf(path);
				if (from !== -1 && to !== -1) {
					const [start, end] = from <= to ? [from, to] : [to, from];
					const range = order.slice(start, end + 1);
					set({ selection: [...new Set([...current, ...range])] });
					return;
				}
			}

			set({
				selection: current.includes(path) ? current.filter((entry) => entry !== path) : [...current, path],
				selectionAnchor: path,
			});
		},

		selectAllSessions() {
			const state = get();
			// The sessions tab includes the open session: deleting it first closes it
			// (starting a fresh session) and then removes it, like any other row. The
			// archived tab selects what the restore action can address. The tree paints
			// every project, so the whole tree is what "all" means here.
			const paths = selectableSessions(state);
			const everythingSelected = paths.length > 0 && paths.every((path) => state.selection?.includes(path));
			set({ selection: everythingSelected ? [] : paths, selectionAnchor: paths[0] ?? null });
		},

		cancelSelection() {
			set({ selection: null, selectionAnchor: null });
		},

		async deleteSelected() {
			const selection = get().selection;
			if (!selection?.length) return;
			await get().deleteSessions(selection);
		},

		async deleteOne(path) {
			await get().deleteSessions([path]);
		},

		async archiveSelected() {
			const selection = get().selection;
			if (!selection?.length) return;
			await get().archiveSessions(selection);
		},

		async archiveOne(path) {
			await get().archiveSessions([path]);
		},

		openArchive() {
			// Marked paths belong to the list that was on screen, so a tab switch
			// starts clean rather than carrying a stale selection across.
			set({ archiveOpen: true, selection: null, selectionAnchor: null });
			// The rail swaps every project's rows, not only the active one; background
			// archived listings are snapshots from the last refresh, so re-read them.
			for (const key of get().workspaceOrder) {
				if (key !== get().activeWorkspaceKey) void get().refreshWorkspaceSessions(key);
			}
		},

		closeArchive() {
			// The preview belongs to the archived list: leaving the list hands the column
			// back to the conversation instead of leaving history on screen.
			beginPreviewRead();
			set({ archiveOpen: false, selection: null, selectionAnchor: null, sessionPreview: null });
		},

		async restoreOne(path) {
			await get().restoreSessions([path]);
		},

		async restoreSelected() {
			const selection = get().selection;
			if (!selection?.length) return;
			await get().restoreSessions(selection);
		},

		async archiveSessions(paths) {
			if (paths.length === 0) return;
			const owners = projectKeysFor(get(), paths);
			set({ archivingSessions: true });
			try {
				const closedActive = await closeOpenSessionInBatch(api, paths);
				const result = await window.pi.archiveSessions(paths);
				// Rows leave the list only once the file actually moved; a row the main
				// process could not take keeps its selection so the notice has a target.
				const moved = new Set(result.moved);
				get().forgetSplitPanes([...moved]);
				const previewed = get().sessionPreview;
				if (previewed && moved.has(previewed.summary.path)) get().closeSessionPreview();
				// Archive moves the file, so the old path stops naming a live session;
				// a stale pin would sit in the settings forever.
				void useUiStore.getState().unpinSessions([...moved]);
				set((state) => ({
					sessions: state.sessions.filter((session) => !moved.has(session.path)),
					...selectionAfterBatch(state, moved),
					...withoutSessionActivity(state, moved),
				}));
				if (result.moved.length > 0) {
					get().pushNotice(
						"success",
						t(result.moved.length === 1 ? "store.archivedOne" : "store.archivedMany", { count: result.moved.length }),
					);
				}
				reportMoveFailures(result.failed, "store.archiveFailed", get().pushNotice);
				if (closedActive) await get().loadTranscript();
				await get().refreshSessions();
				await refreshProjectListings(get, owners);
			} catch (error) {
				get().pushNotice("error", errorMessage(error));
			} finally {
				set({ archivingSessions: false });
			}
		},

		async restoreSessions(paths) {
			if (paths.length === 0) return;
			const owners = projectKeysFor(get(), paths);
			set({ archivingSessions: true });
			try {
				const result = await window.pi.restoreSessions(paths);
				const restored = new Set(result.moved);
				// A restored session is back in the live list, so a preview of it has
				// nothing left to describe.
				const previewed = get().sessionPreview;
				if (previewed && restored.has(previewed.summary.path)) get().closeSessionPreview();
				set((state) => ({
					archivedSessions: state.archivedSessions.filter((session) => !restored.has(session.path)),
					...selectionAfterBatch(state, restored),
				}));
				if (result.moved.length > 0) {
					get().pushNotice(
						"success",
						t(result.moved.length === 1 ? "store.restoredOne" : "store.restoredMany", { count: result.moved.length }),
					);
				}
				reportMoveFailures(result.failed, "store.restoreFailed", get().pushNotice);
				await get().refreshSessions();
				await refreshProjectListings(get, owners);
			} catch (error) {
				get().pushNotice("error", errorMessage(error));
			} finally {
				set({ archivingSessions: false });
			}
		},

		async deleteSessions(paths) {
			if (paths.length === 0) return;
			const owners = projectKeysFor(get(), paths);
			set({ deletingSessions: true });
			try {
				const closedActive = await closeOpenSessionInBatch(api, paths);
				const result = await window.pi.deleteSessions(paths);
				// Drop the deleted entries immediately so the list responds without a reload.
				const removed = new Set(result.deleted);
				get().forgetSplitPanes([...removed]);
				void useUiStore.getState().unpinSessions([...removed]);
				for (const path of removed) {
					activity.forgetSessionPath(path);
					activity.markSessionUsed(path);
				}
				// A deleted archived row has nothing left to preview in the main column.
				const previewed = get().sessionPreview;
				if (previewed && removed.has(previewed.summary.path)) get().closeSessionPreview();
				set((state) => ({
					sessions: state.sessions.filter((session) => !removed.has(session.path)),
					// Archived rows are deletable too, so a batch from that list has to
					// leave it immediately rather than wait for the next reload.
					archivedSessions: state.archivedSessions.filter((session) => !removed.has(session.path)),
					...selectionAfterBatch(state, removed),
					...withoutSessionActivity(state, removed),
				}));

				const parts: string[] = [];
				if (result.movedToTrash > 0) parts.push(t("store.trashCount", { count: result.movedToTrash }));
				if (result.permanentlyDeleted > 0) parts.push(t("store.permanentCount", { count: result.permanentlyDeleted }));
				if (parts.length) {
					get().pushNotice(
						"success",
						t(result.deleted.length === 1 ? "store.deletedOne" : "store.deletedMany", {
							count: result.deleted.length,
						}),
						parts.join(" · "),
					);
				}
				reportMoveFailures(result.failed, "store.deleteFailed", get().pushNotice);
				if (closedActive) await get().loadTranscript();
				await get().refreshSessions();
				await refreshProjectListings(get, owners);
			} catch (error) {
				get().pushNotice("error", errorMessage(error));
			} finally {
				set({ deletingSessions: false });
			}
		},

		async renameSession(path, name, workspaceKey) {
			try {
				await window.pi.renameSession(path, name);
				// A renamed row of another project is not in the active listing; refreshing
				// the flat list there would leave the old title under that folder.
				if (workspaceKey && workspaceKey !== get().activeWorkspaceKey) {
					await get().refreshWorkspaceSessions(workspaceKey);
				} else {
					await get().refreshSessions();
				}
				// The open session's title lives in pi's state, not only in the file.
				if (path === get().activePath) await get().refreshState();
			} catch (error) {
				get().pushNotice("error", t("store.renameFailed"), errorMessage(error));
			}
		},

		async previewSession(entry, historyEntryId, options) {
			// The row toggles: pressing the archived session already on screen returns to
			// the chat, exactly like the file viewer's rows do.
			if (get().sessionPreview?.summary.path === entry.path) {
				get().closeSessionPreview();
				return;
			}
			const request = beginPreviewRead();
			const source = { summary: entry, historyEntryId, ...(options?.readOnly ? { readOnly: true } : {}) };
			set({
				// The preview takes the transcript's place, so an open file or comparison
				// has to give the column back.
				previewPath: null,
				diffChange: null,
				diffCommit: null,
				sessionPreview: { ...source, loading: true, items: [], tools: {} },
			});
			try {
				const messages = await window.pi.readSessionMessages(entry.path);
				// A second click may have opened another row, or closed the preview, while
				// the file was being read.
				if (!isPreviewReadCurrent(request)) return;
				const items = itemsFromMessages(messages, useUiStore.getState().locale);
				const target = historyEntryId ? items.find((item) => item.entryId === historyEntryId) : undefined;
				if (historyEntryId && !target) throw new Error(t("history.unavailable"));
				set({
					sessionPreview: {
						...source,
						focus: target ? { id: target.id, nonce: 1 } : undefined,
						loading: false,
						items,
						tools: toolsFromMessages(messages),
					},
				});
			} catch (error) {
				if (!isPreviewReadCurrent(request)) return;
				set({ sessionPreview: { ...source, loading: false, items: [], tools: {}, error: errorMessage(error) } });
			}
		},

		closeSessionPreview() {
			// Bumping the sequence drops a read that is still in flight.
			beginPreviewRead();
			set({ sessionPreview: null });
		},
	};
}
