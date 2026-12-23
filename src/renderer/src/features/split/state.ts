/**
 * Store actions for split view.
 *
 * The main column always shows the active session; `extraPanes` holds the sessions
 * beside it. A pane opens its own pi process in the background (so the shared
 * active session never moves), receives that process's events through the normal
 * handler, and folds them into its own view (see model.ts).
 */
import type { PiStatusPayload } from "@shared/protocol/types";
import { errorMessage } from "@shared/domain/errors";

import { useUiStore } from "../../app/settings-store";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { t } from "../../i18n";
import { presentError } from "../../shared/lib/error-display";
import { timingFields } from "../chat/model";
import { keyForCwd } from "../workspace/model";
import {
	emptyPaneView,
	MAX_SPLIT_EXTRAS,
	moveSplitOrder,
	splitPaths,
	viewFromActive,
	viewFromTranscript,
	type SplitPane as SplitPaneState,
} from "./model";

/** The session keys the main process must keep alive for the panes on screen. */
function retention(panes: readonly SplitPaneState[]): string[] {
	return panes.map((pane) => pane.sessionKey).filter((key): key is string => Boolean(key));
}

function syncRetention(panes: readonly SplitPaneState[]): void {
	// Older test bridges and a browser tab on an old desktop may not expose the
	// retention call; a missing pin only costs the background grace period.
	const bridge = window.pi as { retainSessions?: (keys: string[]) => Promise<void> };
	if (typeof bridge.retainSessions !== "function") return;
	void bridge.retainSessions(retention(panes)).catch(() => undefined);
}

function replacePane(
	panes: readonly SplitPaneState[],
	path: string,
	change: (pane: SplitPaneState) => SplitPaneState,
): SplitPaneState[] {
	return panes.map((pane) => (pane.path === path ? change(pane) : pane));
}

/** The session on screen as an extra pane, for the swap when a pane is focused. */
function captureActivePane(state: PiStore): SplitPaneState | undefined {
	if (!state.activePath || !state.activeSessionKey) return undefined;
	return {
		path: state.activePath,
		sessionKey: state.activeSessionKey,
		cwd: state.cwd,
		workspaceKey: state.activeWorkspaceKey,
		status: state.status,
		message: state.statusMessage,
		view: viewFromActive(state),
	};
}

/** Split view state and the session opens it performs. */
export function createSplitActions(
	api: StoreApi,
): Pick<
	PiStore,
	| "extraPanes"
	| "splitOrder"
	| "handleSplitStatus"
	| "addSplitPane"
	| "newSplitSession"
	| "focusSplitPane"
	| "closeActivePane"
	| "closeSplitPane"
	| "reorderSplitPanes"
	| "forgetSplitPanes"
	| "refreshSplitPane"
	| "syncSplitRetention"
> {
	const { get, set } = api;

	const update = (path: string, change: (pane: SplitPaneState) => SplitPaneState): void => {
		set((state) => ({ extraPanes: replacePane(state.extraPanes, path, change) }));
	};

	return {
		extraPanes: [],
		splitOrder: [],

		handleSplitStatus(payload: PiStatusPayload) {
			if (!payload.sessionKey && !payload.sessionPath) return;
			const key = payload.sessionKey;
			const path = payload.sessionPath;
			const pane = get().extraPanes.find(
				(entry) => (key !== undefined && entry.sessionKey === key) || (path !== undefined && entry.path === path),
			);
			if (!pane) return;
			const ended = payload.status === "stopped" || payload.status === "error";
			const paneMessage =
				payload.status === "error" ? presentError(payload.message, payload.stderr)?.message : payload.message;
			update(pane.path, (entry) => ({
				...entry,
				sessionKey: key ?? entry.sessionKey,
				status: payload.status,
				message: paneMessage,
				view: {
					...entry.view,
					session: payload.state
						? payload.state
						: ended && entry.view.session
							? { ...entry.view.session, isStreaming: false, isCompacting: false }
							: entry.view.session,
				},
			}));
			syncRetention(get().extraPanes);
			if (payload.status === "ready" && !payload.state && payload.sessionPath) {
				void get().refreshSplitPane(payload.sessionPath);
			}
		},

		async addSplitPane(path, cwd) {
			if (!path) return;
			const state = get();
			if (state.runtimeMissing) {
				const workspaceKey = keyForCwd(state.workspaces, cwd ?? state.cwd) ?? state.activeWorkspaceKey;
				await get().openWorkspaceSession(workspaceKey, path);
				return;
			}
			if (path === state.activePath) return;
			// A pane already showing the session is a focus request, not a duplicate.
			if (state.extraPanes.some((pane) => pane.path === path)) {
				await get().focusSplitPane(path);
				return;
			}
			if (state.extraPanes.length >= MAX_SPLIT_EXTRAS) {
				get().pushNotice("warning", t("split.limit", { count: MAX_SPLIT_EXTRAS + 1 }));
				return;
			}
			// A pane names its own project: the session may come from the folder on
			// screen (a drag) or from another open project (its row's open-beside
			// action), so the default would pin it to the wrong one.
			const target = cwd ?? state.cwd;
			const workspaceKey = keyForCwd(state.workspaces, target) ?? state.activeWorkspaceKey;
			const pane: SplitPaneState = {
				path,
				cwd: target,
				workspaceKey,
				status: "starting",
				view: emptyPaneView(),
			};
			// The pane appears at once and fills from the stored transcript; a remote
			// read or a cold boot must not leave the grid waiting on an empty cell.
			// Splitting is a chat action, so an open viewer hands the column back.
			set((prev) => {
				// The active column is the first cell of an empty order; a pane appended
				// after it must not become the only path in the render list.
				const order =
					prev.activePath && !prev.splitOrder.includes(prev.activePath)
						? [prev.activePath, ...prev.splitOrder]
						: [...prev.splitOrder];
				return {
					extraPanes: [...prev.extraPanes, pane],
					splitOrder: order.includes(path) ? order : [...order, path],
					previewPath: null,
					diffChange: null,
					diffCommit: null,
					sessionPreview: null,
				};
			});
			const messages = await window.pi.readSessionMessages(path).catch(() => []);
			if (messages.length > 0) {
				// Events for an already-running process can fold while the file is being
				// read; their view is newer than the stored transcript and must win.
				update(path, (entry) =>
					entry.view.items.length === 0 && entry.view.streaming === null
						? { ...entry, view: viewFromTranscript(messages, useUiStore.getState().locale, entry.view.session) }
						: entry,
				);
			}

			try {
				// A populated pane would discard pi's full get_messages response.
				// Keep the fallback for empty files, failed reads and hidden entries.
				const current = get().extraPanes.find((entry) => entry.path === path);
				if (!current) return;
				const answer = current.view.items.length
					? await window.pi.openBackground(path, target, true)
					: await window.pi.openBackground(path, target);
				const presentedErr = answer.status === "error" ? presentError(answer.message, answer.stderr) : undefined;
				update(path, (entry) => {
					// Events can already have folded into the pane while the open was
					// answering; only an empty pane takes the answer's transcript.
					const transcript =
						entry.view.items.length === 0 && answer.transcript
							? viewFromTranscript(answer.transcript, useUiStore.getState().locale, answer.state ?? entry.view.session)
							: undefined;
					// A fast boot can announce `ready` while the open's cold answer is still
					// on its way; that answer says `starting` and must not move the pane back.
					const status = answer.status === "starting" && entry.status !== "starting" ? entry.status : answer.status;
					return {
						...entry,
						sessionKey: answer.sessionKey ?? entry.sessionKey,
						status,
						message: status === entry.status ? entry.message : presentedErr ? presentedErr.message : answer.message,
						view: transcript
							? { ...transcript, ...timingFields(entry.view), rate: entry.view.rate, streaming: entry.view.streaming }
							: answer.state
								? { ...entry.view, session: answer.state }
								: entry.view,
					};
				});
				if (answer.status === "error") {
					if (presentedErr) get().pushNotice("error", presentedErr.message, presentedErr.detail);
					return;
				}
				syncRetention(get().extraPanes);
				if (answer.status !== "ready") {
					// The boot's ready status can beat this answer into the renderer, and a
					// pane that did not exist yet would have dropped it. A ready process is
					// visible in the live listing, so read its state back instead of waiting.
					const live = await window.pi.getLiveSessions().catch(() => []);
					if (live.some((session) => session.sessionFile === path)) await get().refreshSplitPane(path);
				}
			} catch (error) {
				const presented = presentError(t("split.openFailed"), errorMessage(error));
				update(path, (entry) => ({ ...entry, status: "error", message: presented?.message }));
				if (presented) get().pushNotice("error", presented.message, presented.detail);
			}
		},

		async newSplitSession(cwd) {
			const before = get();
			// The new conversation takes the main column, so the session on screen is
			// what becomes the pane; without one there is nothing to place beside.
			const previous = before.activePath ? { path: before.activePath, cwd: before.cwd } : undefined;
			if (!previous) {
				await before.newSession({ cwd });
				return;
			}
			if (before.extraPanes.length >= MAX_SPLIT_EXTRAS) {
				get().pushNotice("warning", t("split.limit", { count: MAX_SPLIT_EXTRAS + 1 }));
				return;
			}
			await before.newSession({ cwd });
			// The press is a focus of the untouched blank (or a failed boot) when the
			// column did not move; the session on screen then has no second pane. An
			// untouched blank the open left behind is skipped too: it has nothing to
			// read, and its process is the one the new session took over.
			if (get().activePath === previous.path || before.blankSessionPath === previous.path) return;
			await get().addSplitPane(previous.path, previous.cwd);
		},

		async focusSplitPane(path) {
			const before = get();
			const target = before.extraPanes.find((pane) => pane.path === path);
			if (!target || path === before.activePath) return;
			const captured = captureActivePane(before);
			const added = Boolean(captured && !before.extraPanes.some((pane) => pane.path === captured.path));
			// Put the outgoing column in the grid before the switch. While it is still
			// active the order renders it as the active cell, so the duplicate entry is
			// invisible; after `commitOpen` removes the selected pane, the outgoing one
			// is already in place and no cell blinks empty. The order itself never moves.
			if (captured && added) set((state) => ({ extraPanes: [...state.extraPanes, captured] }));
			// `fromSplit` keeps switchSession from routing back into this action; the
			// pane's folder rides along, because promoting a column of another project
			// moves the view to that project.
			await before.switchSession(path, { fromSplit: true, cwd: target.cwd });
			if (get().activePath !== path) {
				if (captured && added) {
					set((state) => ({ extraPanes: state.extraPanes.filter((pane) => pane.path !== captured.path) }));
				}
				return;
			}
			// The promoted pane is the active column now; it must not stay in the grid.
			set((state) => ({ extraPanes: state.extraPanes.filter((pane) => pane.path !== path) }));
			syncRetention(get().extraPanes);
		},

		async closeActivePane() {
			const before = get();
			const closed = before.activePath;
			if (!closed) return;
			const order = before.splitOrder.length
				? before.splitOrder
				: [closed, ...before.extraPanes.map((pane) => pane.path)];
			const index = order.indexOf(closed);
			const isExtra = (path: string) => before.extraPanes.some((pane) => pane.path === path);
			// The next pane in grid order takes over, falling back to the previous one
			// at the right edge. With the active column first that is the second pane.
			const next =
				(index >= 0 ? order.slice(index + 1).find(isExtra) : undefined) ??
				(index > 0 ? [...order.slice(0, index)].reverse().find(isExtra) : undefined) ??
				before.extraPanes[0]?.path;
			if (!next) return;
			const nextPane = before.extraPanes.find((pane) => pane.path === next);
			// `closeActive` tells commitOpen to drop the closed path from the order in
			// the same update that promotes the next pane.
			await before.switchSession(next, { fromSplit: true, closeActive: true, cwd: nextPane?.cwd });
			syncRetention(get().extraPanes);
		},

		closeSplitPane(path) {
			set((state) => ({
				extraPanes: state.extraPanes.filter((pane) => pane.path !== path),
				splitOrder: state.splitOrder.filter((entry) => entry !== path),
			}));
			syncRetention(get().extraPanes);
		},

		reorderSplitPanes(from, to, after) {
			const state = get();
			const order = splitPaths(
				state.activePath,
				state.extraPanes.map((pane) => pane.path),
				state.splitOrder,
			);
			set({ splitOrder: moveSplitOrder(order, from, to, after) });
		},

		forgetSplitPanes(paths) {
			const drop = new Set(paths);
			set((state) => ({
				extraPanes: state.extraPanes.filter((pane) => !drop.has(pane.path)),
				splitOrder: state.splitOrder.filter((path) => !drop.has(path)),
			}));
			syncRetention(get().extraPanes);
		},

		async refreshSplitPane(path) {
			if (!get().extraPanes.some((pane) => pane.path === path)) return;
			try {
				// A read during a load answers for the session pi is leaving, so this is
				// only safe once the process reported ready; the caller checks that.
				const state = await window.pi.getState(path);
				update(path, (entry) => ({ ...entry, view: { ...entry.view, session: state } }));
			} catch {
				// Advisory: the pane keeps the state its own status carried.
			}
		},

		syncSplitRetention() {
			syncRetention(get().extraPanes);
		},
	};
}
