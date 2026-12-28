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

import { unavailable, harnessCapabilities } from "../../app/session-harness";
import { useUiStore } from "../../app/settings-store";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { t } from "../../i18n";
import { presentError } from "../../shared/lib/error-display";
import { harnessOfSession } from "@shared/domain/harness";
import { keyForCwd } from "../workspace/model";
import {
	emptyPaneView,
	MAX_SPLIT_EXTRAS,
	moveSplitOrder,
	splitPaths,
	viewFromActive,
	ownsSession,
	mergePaneHistory,
	type SplitPane as SplitPaneState,
} from "./model";

/** The session keys the main process must keep alive for the panes on screen. */
function retention(panes: readonly SplitPaneState[]): string[] {
	return panes.map((pane) => pane.sessionKey).filter((key): key is string => Boolean(key));
}

async function syncRetention(panes: readonly SplitPaneState[]): Promise<void> {
	// Older test bridges and a browser tab on an old desktop may not expose the
	// retention call; a missing pin only costs the background grace period.
	const bridge = window.pi as { retainSessions?: (keys: string[]) => Promise<void> };
	if (typeof bridge.retainSessions !== "function") return;
	await bridge.retainSessions(retention(panes)).catch(() => undefined);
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
		openId: Symbol(),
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
	{
		restoredPane,
		savePane,
	}: {
		restoredPane: (key: string, open?: PiStatusPayload) => SplitPaneState["view"] | undefined;
		savePane: (pane: SplitPaneState) => void;
	},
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
	| "refreshSplitStats"
	| "syncSplitRetention"
> {
	const { get, set } = api;

	const opening = new Map<symbol, Promise<void>>();
	const statsReads = new Map<string, symbol>();
	let focusRequest = 0;
	// Avoid opening a second child for a pane still loading its first page.
	const waitForPane = async (pane: SplitPaneState) => {
		const request = ++focusRequest;
		const active = get().activeSessionKey;
		await opening.get(pane.openId);
		return (
			request === focusRequest &&
			get().activeSessionKey === active &&
			get().extraPanes.some((entry) => entry.openId === pane.openId)
		);
	};
	const update = (path: string, change: (pane: SplitPaneState) => SplitPaneState): void => {
		set((state) => ({ extraPanes: replacePane(state.extraPanes, path, change) }));
	};

	const hydrate = async (pane: SplitPaneState) => {
		const { path, sessionKey: key, openId } = pane;
		if (!key || pane.status !== "ready") return;
		void get().refreshSplitStats(path);
		if (pane.view.historyReady || !window.pi.getMessagesPage) return;
		const page = await window.pi.getMessagesPage(key, Number.MAX_SAFE_INTEGER);
		update(path, (entry) =>
			entry.openId === openId && entry.sessionKey === key && !entry.view.historyReady
				? {
						...entry,
						view: mergePaneHistory(entry.view, page.messages, useUiStore.getState().locale, page.offset, page.total),
					}
				: entry,
		);
	};

	return {
		extraPanes: [],
		splitOrder: [],

		handleSplitStatus(payload: PiStatusPayload) {
			if (!payload.sessionKey && !payload.sessionPath) return;
			const key = payload.sessionKey;
			const pane = get().extraPanes.find((entry) => ownsSession(entry, payload));
			if (!pane) return;
			const ended = payload.status === "stopped" || payload.status === "error";
			const paneMessage =
				payload.status === "error"
					? presentError(payload.message, payload.stderr, payload.harnessId ?? harnessOfSession({ path: pane.path }))
							?.message
					: payload.message;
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
			void syncRetention(get().extraPanes)
				.then(async () => {
					const current = get().extraPanes.find((entry) => entry.openId === pane.openId);
					if (!current || current.status !== "ready" || opening.has(current.openId)) return;
					if (!payload.state) void get().refreshSplitPane(current.path);
					await hydrate(current);
				})
				.catch(() => undefined);
		},

		async addSplitPane(path, cwd) {
			if (!path) return;
			const state = get();
			if (unavailable(state, harnessOfSession({ path }))) {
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
			const openId = Symbol();
			let finished!: () => void;
			opening.set(
				openId,
				new Promise((resolve) => {
					finished = resolve;
				}),
			);
			const pane: SplitPaneState = {
				joining: true,
				openId,
				path,
				cwd: target,
				workspaceKey,
				status: "starting",
				view: emptyPaneView(),
			};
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
			const current = () => get().extraPanes.find((entry) => entry.openId === openId);
			try {
				// Native pages follow the live branch. Only older Pi bridges need a disk preview.
				const legacy =
					!window.pi.getMessagesPage && harnessCapabilities(harnessOfSession({ path }), state.harnesses).dormantPreview;
				const disk = legacy ? await window.pi.readSessionMessages(path).catch(() => []) : [];
				if (!current()) return;
				const answer = disk.length
					? await window.pi.openBackground(path, target, true)
					: await window.pi.openBackground(path, target);
				if (!current()) return;
				const presentedErr =
					answer.status === "error"
						? presentError(answer.message, answer.stderr, answer.harnessId ?? harnessOfSession({ path }))
						: undefined;
				update(path, (entry) => {
					const key = answer.sessionKey ?? entry.sessionKey;
					const status = answer.status === "starting" && entry.status !== "starting" ? entry.status : answer.status;
					const base = entry.sessionKey && key !== entry.sessionKey ? emptyPaneView() : entry.view;
					const snapshot = !legacy && !entry.sessionKey && key && !answer.transcript ? restoredPane(key) : undefined;
					const replay = key && answer.liveReplay ? restoredPane(key, answer) : undefined;
					const view = replay ?? snapshot ?? base;
					const messages = answer.transcript ?? (disk.length ? disk : undefined);
					return {
						...entry,
						joining: false,
						sessionKey: key,
						status,
						message: status === entry.status ? entry.message : presentedErr ? presentedErr.message : answer.message,
						view: {
							...(messages
								? mergePaneHistory(
										view,
										messages,
										useUiStore.getState().locale,
										answer.transcriptOffset,
										answer.transcriptTotal,
									)
								: view),
							historyReady: !!messages || view.historyReady || !window.pi.getMessagesPage,
							session: replay?.session ?? base.session ?? answer.state ?? view.session,
						},
					};
				});
				if (answer.status === "error") {
					if (presentedErr) get().pushNotice("error", presentedErr.message, presentedErr.detail);
					return;
				}
				await syncRetention(get().extraPanes);
				const opened = current();
				if (!opened) return;
				if (opened.status === "ready") {
					await hydrate(opened);
				} else {
					// The boot's ready status can beat this answer into the renderer, and a
					// pane that did not exist yet would have dropped it. A ready process is
					// visible in the live listing, so read its state back instead of waiting.
					const live = await window.pi.getLiveSessions().catch(() => []);
					if (current() && live.some((session) => session.sessionKey === opened.sessionKey))
						await get().refreshSplitPane(path);
					const ready = current();
					if (ready) await hydrate(ready);
				}
			} catch (error) {
				if (!current()) return;
				const presented = presentError(t("split.openFailed"), errorMessage(error), harnessOfSession({ path }));
				update(path, (entry) => ({ ...entry, status: "error", message: presented?.message }));
				if (presented) get().pushNotice("error", presented.message, presented.detail);
			} finally {
				opening.delete(openId);
				finished();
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
			const captured = captureActivePane(before);
			if (!captured || before.blankSessionPath === previous.path || before.dormant) {
				await before.newSession({ cwd });
				if (get().activePath !== previous.path && before.blankSessionPath !== previous.path)
					await get().addSplitPane(previous.path, previous.cwd);
				return;
			}
			// Pin before newSession can claim the idle child for a different session.
			set({ extraPanes: [...before.extraPanes, captured] });
			await syncRetention(get().extraPanes);
			await before.newSession({ cwd });
			if (get().activePath === previous.path) {
				set((state) => ({ extraPanes: state.extraPanes.filter((entry) => entry.path !== previous.path) }));
				void syncRetention(get().extraPanes);
			} else {
				set((state) => ({
					splitOrder: splitPaths(
						state.activePath,
						state.extraPanes.map((entry) => entry.path),
						state.splitOrder,
					),
				}));
			}
		},

		async focusSplitPane(path) {
			const target = get().extraPanes.find((pane) => pane.path === path);
			if (!target || path === get().activePath || !(await waitForPane(target))) return;
			const before = get();
			const captured = captureActivePane(before);
			const added = Boolean(captured && !before.extraPanes.some((pane) => pane.path === captured.path));
			// Put the outgoing column in the grid before the switch. While it is still
			// active the order renders it as the active cell, so the duplicate entry is
			// invisible; after `commitOpen` removes the selected pane, the outgoing one
			// is already in place and no cell blinks empty. The order itself never moves.
			if (captured && added) {
				set((state) => ({ extraPanes: [...state.extraPanes, captured] }));
				void syncRetention(get().extraPanes);
			}
			// `fromSplit` keeps switchSession from routing back into this action; the
			// pane's folder rides along, because promoting a column of another project
			// moves the view to that project.
			await before.switchSession(path, { fromSplit: true, cwd: target.cwd });
			if (get().activePath !== path) {
				if (captured && added && get().activePath === captured.path) {
					set((state) => ({ extraPanes: state.extraPanes.filter((pane) => pane.path !== captured.path) }));
					void syncRetention(get().extraPanes);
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
			if (!nextPane || !(await waitForPane(nextPane))) return;
			// `closeActive` tells commitOpen to drop the closed path from the order in
			// the same update that promotes the next pane.
			await before.switchSession(next, { fromSplit: true, closeActive: true, cwd: nextPane.cwd });
			syncRetention(get().extraPanes);
		},

		closeSplitPane(path) {
			const pane = get().extraPanes.find((entry) => entry.path === path);
			if (pane) savePane(pane);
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

		async refreshSplitStats(path) {
			const pane = get().extraPanes.find((entry) => entry.path === path);
			if (!pane?.sessionKey || pane.status !== "ready") return;
			const read = Symbol();
			statsReads.set(path, read);
			try {
				const stats = await window.pi.getSessionStats(pane.sessionKey);
				if (statsReads.get(path) !== read) return;
				if (!stats || (stats.sessionFile && stats.sessionFile !== path)) return;
				update(path, (entry) =>
					entry.sessionKey === pane.sessionKey && entry.openId === pane.openId && entry.view.stats === pane.view.stats
						? { ...entry, view: { ...entry.view, stats } }
						: entry,
				);
			} catch {
				// Keep the last reading when a process is switching or lacks statistics.
			} finally {
				if (statsReads.get(path) === read) statsReads.delete(path);
			}
		},

		async refreshSplitPane(path) {
			const pane = get().extraPanes.find((entry) => entry.path === path);
			if (!pane) return;
			try {
				// A read during a load answers for the session pi is leaving, so this is
				// only safe once the process reported ready; the caller checks that.
				const state = await window.pi.getState(path);
				update(path, (entry) =>
					entry.openId === pane.openId &&
					entry.sessionKey === pane.sessionKey &&
					entry.view.session === pane.view.session
						? { ...entry, status: "ready", view: { ...entry.view, session: state } }
						: entry,
				);
			} catch {
				// Advisory: the pane keeps the state its own status carried.
			}
		},

		syncSplitRetention() {
			syncRetention(get().extraPanes);
		},
	};
}
