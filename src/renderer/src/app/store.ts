/**
 * Renderer state: pi process status, session metadata and transcript.
 *
 * The transcript is built exclusively from pi's event stream using the pure
 * reducer in lib/transcript.ts. Only the user's own prompt is inserted
 * optimistically, and it is reconciled when pi echoes the user message back.
 */
import { create } from "zustand";

import { THINKING_LEVELS, type PiStatusPayload, type ProjectTrustState } from "@shared/protocol/types";
import { errorMessage } from "@shared/domain/errors";

import { t } from "../i18n";
import type { PiStore } from "./store-types";
import { createNoticeActions, reportCompaction } from "../features/notifications/state";
import { createWorkspaceActions } from "../features/workspace/state";
import { keyForCwd } from "../features/workspace/model";
import { viewsOf } from "../features/workspace/lib/views";
import { createSessionActions, runningSessionsFrom } from "../features/sessions/state";
import { createSplitActions } from "../features/split/state";
import { tauriCore } from "./bridge-tauri";
import type { StoreApi } from "./store-api";
import { DEFAULT_CHARS_PER_TOKEN } from "../features/chat/model";
import { createChatActions } from "../features/chat/state";
import { createExtensionActions } from "../features/dialogs/state";
import { forgetSessionPath, markSessionUsed } from "../features/chat/buffers";
import {
	adoptBootstrap,
	applyStatusUpdate,
	attachBridgeListeners,
	commitOpen,
	reportOpenFailure,
	statusFields,
	type StartupResumeRef,
} from "./store-lifecycle";

/**
 * Startup is idempotent: React StrictMode mounts effects twice in development,
 * and subscribing twice would deliver every event (and append every transcript
 * item) twice.
 */
let initializePromise: Promise<void> | undefined;
let bridgeListenersAttached = false;
/** The deferred resume of an adopted connection whose later boot failure should fall back once. */
const startupRef: StartupResumeRef = { resume: undefined, fallbackUsed: false };

/** Incremented per activation so an out-of-order start cannot steal the UI. */
let activationSequence = 0;
let stateReadSequence = 0;

export const usePiStore = create<PiStore>((set, get) => {
	const api: StoreApi = { get, set };
	return {
		...createNoticeActions(api),
		...createWorkspaceActions(api),
		...createChatActions(api),
		...createExtensionActions(api),
		...createSessionActions(api, { markSessionUsed, forgetSessionPath }),
		...createSplitActions(api),
		bootstrap: undefined,
		status: "starting",
		dormant: false,
		cwd: "",
		workspaces: {},
		workspaceOrder: [],
		activeWorkspaceKey: "",
		activeSessionKey: undefined,
		activePath: undefined,
		runningSessions: {},
		autoContinue: null,
		opening: null,
		finishedSessions: {},
		sessionRates: {},
		trustNotice: null,

		session: null,
		items: [],
		tools: {},
		streaming: null,
		liveRate: undefined,
		rateSample: undefined,
		rateStartedAt: undefined,
		firstTokenAt: undefined,
		lastTokenAt: undefined,
		ttft: undefined,
		runStartedAt: undefined,
		runSettledAt: undefined,
		charsPerToken: DEFAULT_CHARS_PER_TOKEN,
		searchOpen: false,
		queue: { steering: [], followUp: [] },
		queueImages: { steering: [], followUp: [] },

		models: [],
		// pi's levels are fixed; the first read narrows them to the model's own.
		thinkingLevels: THINKING_LEVELS,
		stats: null,
		sessions: [],
		archivedSessions: [],
		archiveOpen: false,
		selection: null,
		selectionAnchor: null,
		deletingSessions: false,
		archivingSessions: false,
		workspaceDialogOpen: false,
		previewPath: null,
		diffChange: null,
		diffCommit: null,
		commitFiles: null,
		commitFilesFailed: false,
		commitFile: null,
		sessionPreview: null,
		gitStatus: null,
		gitUnavailable: false,
		gitCommits: [],
		gitCommitting: false,
		gitEpoch: 0,

		notices: [],
		pendingUi: [],
		widgets: {},
		statusEntries: {},
		mcpProblems: {},

		initialize() {
			initializePromise ??= (async () => {
				const bridge = window.pi;
				const bootstrap = await bridge.getBootstrap();
				const activeWorkspaceKey = bootstrap.activeWorkspace ?? bootstrap.cwd;
				const list = bootstrap.workspaces ?? [];
				const archivedSessions = bootstrap.archivedSessions ?? [];
				set({
					bootstrap,
					cwd: bootstrap.cwd,
					workspaces: viewsOf(list, activeWorkspaceKey, bootstrap.sessions, archivedSessions),
					workspaceOrder: list.map((entry) => entry.key),
					activeWorkspaceKey,
					sessions: bootstrap.sessions,
					archivedSessions,
					// Runs that were already streaming when this window was created (a restart
					// that took a draining app back, a reload) sent their `agent_start` to a
					// view that no longer exists.
					runningSessions: runningSessionsFrom(bootstrap.runningSessions),
				});
				// The background folders are not on screen, but their switcher rows
				// need a listing to say whether a run is waiting there.
				for (const entry of list) {
					if (entry.key !== activeWorkspaceKey) void get().refreshWorkspaceSessions(entry.key);
				}

				if (!bridgeListenersAttached) {
					bridgeListenersAttached = true;
					attachBridgeListeners(get);
				}

				// A second window (or a reloaded page) joins the session the app is
				// already showing instead of opening its own: a normal start here would
				// move the shared agent away from the first window's conversation.
				if (!get().activeSessionKey && bootstrap.activeView) {
					await get().handleSessionOpen(bootstrap.activeView);
				}

				// Reserve the blank native session without starting pi or its MCP children.
				// A reloaded view already owns its session and must never replace it.
				const native = Boolean(tauriCore());
				if (!get().activeSessionKey) {
					await get().start({ cwd: bootstrap.cwd, defer: native || undefined });
				}

				// Recovery can launch background agents too. Leave the journal intact
				// until a wake or an explicit session open has actually succeeded.
				if (bridge.resumeInterrupted) {
					const resume = () => {
						void bridge.resumeInterrupted().catch((error: unknown) => {
							get().pushNotice("error", t("store.resumeFailed"), errorMessage(error));
						});
					};
					if (native && get().status !== "ready") {
						const unsubscribe = usePiStore.subscribe((state) => {
							if (state.status !== "ready") return;
							unsubscribe();
							resume();
						});
					} else resume();
				}
			})().catch((error) => {
				// Let a later mount retry instead of caching a rejected promise.
				initializePromise = undefined;
				get().pushNotice("error", t("store.startFailed"), errorMessage(error));
			});
			return initializePromise;
		},

		async start(options) {
			// Any explicit start supersedes the adopted connection's resume; adoptConnection
			// sets this again after its own start returns.
			startupRef.resume = undefined;
			const cwd = options?.cwd ?? get().cwd;
			if (!cwd) return;
			const request = ++activationSequence;
			// Opening a workspace grants trust for this run, so nothing blocks startup.
			// The answer only feeds a notice, so it is fetched while pi boots instead of
			// delaying every start by another filesystem round trip.
			const trust = window.pi.getProjectTrust(cwd).catch(() => null) as Promise<ProjectTrustState | null>;
			// A (re)start replaces the process: the old conversation stays on screen
			// until the answer names the next session, and `opening` holds the send. The
			// MCP report belongs to the process that probed the servers, so the new one
			// starts without a stale grey row and fills its own in when it settles.
			set({ ...statusFields({ status: "starting" }), dormant: false, opening: {}, trustNotice: null, mcpProblems: {} });
			let answer: PiStatusPayload;
			try {
				answer = await window.pi.start({
					cwd,
					sessionPath: options?.sessionPath,
					restart: options?.restart,
					defer: options?.defer,
				});
			} catch (error) {
				// The process is gone: the banner is the only thing left to say so.
				set({ ...statusFields({ status: "error", message: errorMessage(error) }), opening: null });
				get().pushNotice("error", errorMessage(error));
				return;
			}
			if (request !== activationSequence) return;
			await commitOpen(api, answer, {
				cwd,
				workspaceChanged: cwd !== get().cwd,
				requestedPath: options?.sessionPath,
			});
			// The notice may appear a moment after the screen moved; nothing waits for
			// it, and an answer from a superseded start is dropped.
			void trust.then((state) => {
				if (request === activationSequence) set({ trustNotice: state?.sessionOnly ? state : null });
			});
		},

		async handleSessionOpen(payload) {
			// A status for the view already on screen needs no second activation; its
			// own status/event handlers keep it current.
			if (!payload.sessionKey || payload.status === "error") return;
			if (payload.sessionKey === get().activeSessionKey) return;
			// This view is now following a peer, so any local open still in flight is
			// stale and must not take the screen back when its answer arrives.
			startupRef.resume = undefined;
			activationSequence += 1;
			const cwd = payload.cwd ?? get().cwd;
			const workspaceChanged = cwd !== get().cwd;
			await commitOpen(api, payload, { cwd, workspaceChanged, requestedPath: payload.sessionPath });
			if (payload.dormant && payload.sessionKey && payload.sessionPath) {
				// Adopting a dormant view makes this window the one that can wake it, so a
				// boot failure has to fall back to a fresh session here.
				startupRef.resume = { key: payload.sessionKey, cwd };
				startupRef.fallbackUsed = false;
			}
			// A `starting` answer skips commitOpen's refresh, yet a workspace change
			// already dropped the old listing; the new one is needed now.
			if (workspaceChanged) void get().refreshSessions();
		},

		async handleBootstrapChanged(bootstrap) {
			await adoptBootstrap(api, bootstrap, (resume) => {
				startupRef.resume = resume;
				startupRef.fallbackUsed = false;
			});
		},

		async wake() {
			// Only the flag flips here: the `starting` status is already on screen,
			// and the boot's `ready` status is what unlocks the composer.
			if (!get().dormant) return;
			set({ dormant: false });
			try {
				await window.pi.wake();
			} catch (error) {
				get().pushNotice("error", t("store.wakeFailed"), errorMessage(error));
			}
		},

		async applyModelProviders() {
			// Settings only writes the files. pi loads the catalog once per process and
			// has no RPC to reload it, so the new endpoint becomes selectable by
			// restarting the open session, refusing to cut a reply off.
			if (get().session?.isStreaming || Object.values(get().runningSessions).some(Boolean)) {
				get().pushNotice("warning", t("provider.applyBusy"));
				return;
			}
			await get().start({ cwd: get().cwd, sessionPath: get().activePath, restart: true });
		},

		async newSession(options) {
			// Each folder row starts its own session, so the action carries the project
			// it belongs to; no cwd means the folder on screen (the keyboard shortcut).
			const cwd = options?.cwd ?? get().cwd;
			const sameProject = cwd === get().cwd;
			startupRef.resume = undefined;
			// Only one untouched new session may be open per project. Pressing the action
			// again would spawn another pi process and another untitled row; a blank
			// session left in the background is focused instead of duplicated. The flat
			// field is the active folder's; another project keeps its own in its view.
			const target = sameProject ? undefined : get().workspaces[keyForCwd(get().workspaces, cwd) ?? ""];
			const blank = sameProject ? get().blankSessionPath : target?.blankSessionPath;
			if (!options?.force && blank) {
				if (blank !== get().activePath) {
					await get().switchSession(blank, sameProject ? undefined : { cwd });
					// An untouched session exists only inside its process — pi writes no file
					// for it — so one a retirement already dropped cannot be focused again.
					// The press still owes the user a blank, so open a real one.
					if (get().activePath !== blank) await get().newSession({ force: true, cwd });
				}
				return;
			}
			const request = ++activationSequence;
			// A fresh session has no path to light up, but its boot is a wait too.
			set({ opening: {} });
			let answer: PiStatusPayload;
			try {
				answer = await window.pi.newSession(cwd);
			} catch (error) {
				if (request !== activationSequence) return;
				reportOpenFailure(api, errorMessage(error));
				return;
			}
			if (request !== activationSequence) return;
			await commitOpen(api, answer, { cwd, workspaceChanged: !sameProject });
		},

		async openWorkspaceSession(key, path) {
			const state = get();
			const view = state.workspaces[key];
			if (!view) return;
			if (key === state.activeWorkspaceKey) {
				await get().switchSession(path);
				return;
			}
			// The row names another project, so the open has to carry that folder:
			// `switchSession` adopts the process's cwd and moves the view while the
			// panes keep running in the projects they belong to.
			await get().switchSession(path, { cwd: view.cwd });
			// The folder may have been left on its archived list. The row just
			// clicked is a live one, so the tree has to come back to live rows;
			// otherwise the opened session is missing from the list that names it.
			if (get().activeWorkspaceKey === key && get().archiveOpen) get().closeArchive();
		},

		async switchSession(path, options) {
			// A pane of another project opens in that project; a row of the open
			// folder keeps the current cwd.
			const cwd = options?.cwd ?? get().cwd;
			// Clicking a session that a pane already shows is a focus request: the
			// pane swaps with the main column instead of opening a duplicate view.
			if (!options?.fromSplit && get().extraPanes.some((pane) => pane.path === path)) {
				await get().focusSplitPane(path);
				return;
			}
			startupRef.resume = undefined;
			// The open session (a brand new one included, whose file does not exist
			// yet) has nothing to switch to; reopening it would risk re-creating it.
			// A row is now a click target everywhere, so a double click reports twice
			// before the first answer lands; the second must not start it again.
			if (path === get().activePath || path === get().opening?.path) return;
			const request = ++activationSequence;
			// The row lights up with the click; the answer swaps the conversation.
			set({ opening: { path } });
			let answer: PiStatusPayload;
			try {
				answer = await window.pi.switchSession(path, cwd);
			} catch (error) {
				if (request !== activationSequence) return;
				// A click that fails silently looks like a dead UI, so always surface it.
				reportOpenFailure(api, t("store.openFailed"), errorMessage(error));
				return;
			}
			if (request !== activationSequence) return;
			// `focus` answers with the folder its process really runs in, which is the
			// one the view has to adopt when a pane of another project is promoted.
			const target = answer.cwd ?? cwd;
			await commitOpen(api, answer, {
				cwd: target,
				workspaceChanged: target !== get().cwd,
				requestedPath: path,
				fromSplit: options?.fromSplit,
				closeActive: options?.closeActive,
			});
		},

		async refreshState() {
			// An RPC answer describes the session that was active when it was sent. A
			// switch started while it was in flight must not let the old state overwrite
			// the session the user is now looking at (see refreshDetails/refreshStats).
			const request = activationSequence;
			const read = ++stateReadSequence;
			const { activeSessionKey: key, session: before } = get();
			const current = () =>
				request === activationSequence && read === stateReadSequence && key === get().activeSessionKey;
			try {
				const [session, models, thinkingLevels] = await Promise.all([
					window.pi.getState(),
					window.pi.getAvailableModels().catch(() => undefined),
					window.pi.getAvailableThinkingLevels().catch(() => undefined),
				]);
				if (!current()) return;
				// A lifecycle event may have overtaken get_state while the model list
				// was loading. Never let the older answer hide the stop button.
				set((state) => ({
					...(state.session === before ? { session, activePath: session.sessionFile ?? state.activePath } : {}),
					...(models ? { models } : {}),
					...(thinkingLevels?.length ? { thinkingLevels } : {}),
				}));
			} catch (error) {
				if (current()) get().pushNotice("error", errorMessage(error));
			}
		},

		async refreshDetails() {
			// A switch replaces the whole view, so an answer that describes the previous
			// session must not put its models or statistics on the new one.
			const key = get().activeSessionKey;
			const [models, thinkingLevels, stats] = await Promise.all([
				window.pi.getAvailableModels().catch(() => undefined),
				window.pi.getAvailableThinkingLevels().catch(() => undefined),
				window.pi.getSessionStats().catch(() => undefined),
			]);
			if (get().activeSessionKey !== key) return;
			set({
				// A failed read keeps the previous list instead of emptying a picker.
				...(models ? { models } : {}),
				...(thinkingLevels?.length ? { thinkingLevels } : {}),
				...(stats ? { stats } : {}),
			});
		},

		async refreshStats() {
			// A switch replaces the whole view, so an answer that describes the previous
			// session must not put its context window on the new one.
			const request = activationSequence;
			const key = get().activeSessionKey;
			try {
				const stats = await window.pi.getSessionStats();
				if (request !== activationSequence || key !== get().activeSessionKey) return;
				// A failed probe is not a reason to blank the gauge; only a real reading lands.
				if (stats) set({ stats });
			} catch {
				// Advisory: the previous reading stays until the next successful read.
			}
		},

		async setModel(provider, modelId) {
			await window.pi.setModel(provider, modelId);
			await get().refreshState();
		},

		async cycleModel() {
			await window.pi.cycleModel();
			await get().refreshState();
		},

		async setThinkingLevel(level) {
			await window.pi.setThinkingLevel(level);
			await get().refreshState();
		},

		async cycleThinkingLevel() {
			await window.pi.cycleThinkingLevel();
			await get().refreshState();
		},

		async compact() {
			// No notice on success: the header pill already reports compaction while it runs,
			// and it covers automatic compaction too. A refusal ("nothing to compact") is not
			// a failure either, so it gets a quiet line in the user's language instead of
			// pi's sentence; see `reportCompaction` below.
			try {
				reportCompaction(await window.pi.compact(), get().pushNotice);
			} catch (error) {
				// Only reachable when the request itself failed (no pi process, window
				// closing). Even then the message is cleaned, never an IPC trace.
				get().pushNotice("error", t("store.compactionFailed"), errorMessage(error));
			}
			await get().refreshState();
		},

		handleStatus(payload) {
			applyStatusUpdate(api, payload, startupRef);
		},

		handleStderr(line) {
			// Raw upstream text as the detail, like errorMessage everywhere else:
			// pi's own words, not ours to translate.
			get().pushNotice("error", t("store.upstreamError"), line.line);
		},
	};
});
