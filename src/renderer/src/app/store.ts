/** Session activation and shared renderer state for all kernels. */
import { create } from "zustand";

import { harnessOfSession } from "@shared/domain/harness";
import type { PiStatusPayload } from "@shared/protocol/types";
import { errorMessage, stripAnsi } from "@shared/domain/errors";

import { defaultHarness, harnessCapabilities, needsSetup, startupState } from "./session-harness";
import { t } from "../i18n";
import type { PiStore } from "./store-types";
import { createNoticeActions, reportCompaction } from "../features/notifications/state";
import { createWorkspaceActions } from "../features/workspace/state";
import { viewsOf } from "../features/workspace/lib/views";
import { createSessionActions, runningSessionsFrom } from "../features/sessions/state";
import { createSplitActions } from "../features/split/state";
import { tauriCore } from "./bridge-tauri";
import type { StoreApi } from "./store-api";
import { missingRuntimePatch, reportOpenFailure } from "./session-failure";
import { openWorkspaceSession, switchSavedSession } from "./session-switch";
import { restartAgent } from "./restart-agent";
import { DEFAULT_CHARS_PER_TOKEN } from "../features/chat/model";
import { createKernelSetupActions } from "../features/settings/state";
import { createChatActions } from "../features/chat/state";
import { createExtensionActions } from "../features/dialogs/state";
import { forgetSessionPath, markSessionUsed, restoredPane, savePane } from "../features/chat/buffers";
import { invalidateDetailsCache, refreshSessionDetails, setCachedDetails } from "./details-cache";
import {
	adoptBootstrap,
	applyStatusUpdate,
	attachBridgeListeners,
	commitOpen,
	focusSetupGuide,
	isCodexBlank,
	statusFields,
	wakeDormantSession,
	workspaceBlank,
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
let statsReadSequence = 0;

export const usePiStore = create<PiStore>((set, get) => {
	const api: StoreApi = { get, set };
	const initialHarness = defaultHarness();
	return {
		...createNoticeActions(api),
		...createWorkspaceActions(api),
		...createChatActions(api),
		...createKernelSetupActions(api),
		...createExtensionActions(api),
		...createSessionActions(api, { markSessionUsed, forgetSessionPath }),
		...createSplitActions(api, { restoredPane, savePane }),
		bootstrap: undefined,
		status: "starting",
		runtimeMissing: false,
		checkingRuntime: false,
		runtimeCheckFailed: false,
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
		openingPreview: null,
		finishedSessions: {},
		sessionRates: {},
		trustNotice: null,

		session: null,
		transcriptOffset: 0,
		transcriptTotal: 0,
		loadingEarlier: false,
		items: [],
		tools: {},
		streaming: null,
		liveRate: undefined,
		rateDetails: undefined,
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
		thinkingLevels: [],
		harnesses: [],
		activeHarness: initialHarness,
		activeCapabilities: harnessCapabilities(initialHarness, []),
		configOptions: [],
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
		gitCommitsHasMore: false,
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
				// The running view can advance while bootstrap reads its history.
				if (!bridgeListenersAttached) {
					bridgeListenersAttached = true;
					attachBridgeListeners(api);
				}

				const bootstrap = await bridge.getBootstrap();
				const { target, ...initial } = startupState(bootstrap);
				const activeWorkspaceKey = bootstrap.activeWorkspace ?? bootstrap.cwd;
				const list = bootstrap.workspaces ?? [];
				const archivedSessions = bootstrap.archivedSessions ?? [];
				set({
					bootstrap,
					...initial,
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

				const native = Boolean(tauriCore());
				if (!get().activeSessionKey && target) {
					if ("status" in target) await get().handleSessionOpen(target);
					else await get().start(target);
				}

				// Reserve a native blank without booting Pi, including after a stale live open.
				if (!get().activeSessionKey && !get().opening && !get().kernelAuth && get().bootstrap === bootstrap) {
					const id = bootstrap.defaultHarness ?? defaultHarness();
					if (id !== get().activeHarness)
						set({ activeHarness: id, activeCapabilities: harnessCapabilities(id, get().harnesses) });
					if (needsSetup(bootstrap, id)) set(missingRuntimePatch(false));
					else
						await get().start({
							cwd: bootstrap.cwd,
							...(get().activeCapabilities.dormantPreview ? { defer: native || undefined } : { harnessId: id }),
						});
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
			if (isCodexBlank(get(), cwd, options?.sessionPath)) {
				options = { ...options, sessionPath: undefined, harnessId: "codex" };
			}
			const harnessId = options?.sessionPath
				? harnessOfSession({ path: options.sessionPath })
				: (options?.harnessId ?? get().activeHarness);
			const request = ++activationSequence;
			// Only Pi reads .pi project resources. Don't block session startup on the notice.
			const trust = harnessCapabilities(harnessId, get().harnesses).projectTrust
				? window.pi.getProjectTrust(cwd).catch(() => null)
				: undefined;
			// While switching, opening identifies the target. Keep the live status until it takes over.
			if (options?.restart) invalidateDetailsCache(harnessId, cwd);
			set({
				...(get().activeSessionKey && !options?.restart ? {} : statusFields({ status: "starting" })),
				dormant: false,
				opening: options?.sessionPath && !options.restart ? { path: options.sessionPath } : { harnessId },
				openingPreview: null,
				trustNotice: null,
				mcpProblems: {},
			});
			let answer: PiStatusPayload;
			try {
				answer = await window.pi.start({
					cwd,
					sessionPath: options?.sessionPath,
					restart: options?.restart,
					defer: options?.defer,
					...(!options?.sessionPath && (options?.harnessId || harnessId !== "pi") ? { harnessId } : {}),
				});
			} catch (error) {
				answer = { status: "error", harnessId, message: errorMessage(error) };
			}
			if (request !== activationSequence) return;
			await commitOpen(api, answer, {
				cwd,
				workspaceChanged: cwd !== get().cwd,
				requestedPath: options?.sessionPath,
			});
			// The notice may appear a moment after the screen moved; nothing waits for
			// it, and an answer from a superseded start is dropped.
			void trust?.then((state) => {
				if (request === activationSequence && get().activeCapabilities.projectTrust && get().cwd === cwd)
					set({ trustNotice: state?.sessionOnly ? state : null });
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

		wake: () => wakeDormantSession(api),
		restartAgent: () => restartAgent(api),

		async newSession(options) {
			const state = get();
			const cwd = options?.cwd ?? state.cwd;
			const sameProject = cwd === state.cwd;
			const requestedHarness = options?.harnessId ?? state.activeHarness;
			const detected = state.harnesses.some((h) => h.id === options?.harnessId && h.available);
			if (state.runtimeMissing && requestedHarness === state.activeHarness && !detected)
				return focusSetupGuide(api, options?.cwd);
			startupRef.resume = undefined;
			// A Codex blank belongs to its live process. Let the native lookup handle reuse.
			const blank = workspaceBlank(state, cwd);
			const sameHarnessBlank = blank && harnessOfSession({ path: blank }) === requestedHarness;
			if (
				!options?.force &&
				sameHarnessBlank &&
				blank === state.activePath &&
				state.status === "ready" &&
				!state.opening
			) {
				if (state.sessionPreview?.locked) state.closeSessionPreview();
				set({ notices: state.notices.filter((notice) => notice.scope !== "sessionOpen") });
				return;
			}
			if (!options?.force && sameHarnessBlank && requestedHarness !== "codex") {
				await get().switchSession(blank, sameProject ? undefined : { cwd });
				// Pi writes no file for an untouched session. Its process may already be gone.
				if (get().activePath !== blank) await get().newSession({ force: true, cwd, harnessId: requestedHarness });
				return;
			}
			const request = ++activationSequence;
			// A fresh session has no path to light up, but its boot is a wait too.
			set({ opening: { harnessId: requestedHarness }, openingPreview: null });
			let answer: PiStatusPayload;
			try {
				answer =
					requestedHarness === "pi"
						? await window.pi.newSession(cwd)
						: await window.pi.newSession(cwd, requestedHarness);
			} catch (error) {
				if (request !== activationSequence) return;
				reportOpenFailure(api, cwd, { message: errorMessage(error), harnessId: requestedHarness });
				return;
			}
			if (request !== activationSequence) return;
			await commitOpen(api, answer, { cwd, workspaceChanged: !sameProject });
		},

		openWorkspaceSession: (key, path) => openWorkspaceSession(api, key, path),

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
			// Ignore a double click or a request to reopen the session already on screen.
			if (path === (get().opening?.path ?? get().activePath)) {
				if (!get().opening && get().sessionPreview?.locked) get().closeSessionPreview();
				return;
			}
			if (!options?.fromSplit && isCodexBlank(get(), cwd, path)) {
				return get().newSession({ cwd, harnessId: "codex" });
			}
			const request = ++activationSequence;
			await switchSavedSession(api, path, cwd, options, () => request === activationSequence);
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
				setCachedDetails(get().activeHarness, get().cwd, { model: session.model, models, thinkingLevels });
				// A lifecycle event may have overtaken get_state while the model list
				// was loading. Never let the older answer hide the stop button.
				set((state) => ({
					...(state.session === before
						? {
								session,
								activePath: session.sessionFile ?? state.activePath,
								...(session.configOptions ? { configOptions: session.configOptions } : {}),
							}
						: {}),
					...(models ? { models } : {}),
					thinkingLevels: thinkingLevels ?? [],
				}));
			} catch (error) {
				if (current()) get().pushNotice("error", errorMessage(error));
			}
		},

		refreshDetails: () => refreshSessionDetails(api),

		async refreshStats() {
			// A newer read or a pushed snapshot supersedes this RPC, even in the same session.
			const request = activationSequence;
			const read = ++statsReadSequence;
			const { activeSessionKey: key, stats: before } = get();
			try {
				const stats = await window.pi.getSessionStats(key);
				if (request !== activationSequence || key !== get().activeSessionKey) return;
				if (stats && read === statsReadSequence && get().stats === before) set({ stats });
			} catch {
				// Advisory: the previous reading stays until the next successful read.
			}
		},

		async setModel(provider, modelId) {
			await window.pi.setModel(provider, modelId);
			await get().refreshState();
		},
		cycleModel: async () => (await window.pi.cycleModel(), get().refreshState()),
		setThinkingLevel: async (level) => (await window.pi.setThinkingLevel(level), get().refreshState()),
		cycleThinkingLevel: async () => (await window.pi.cycleThinkingLevel(), get().refreshState()),

		async setConfigOption(optionId, value) {
			if (!window.pi.setConfigOption) return;
			const key = get().activeSessionKey;
			const request = activationSequence;
			const next = await window.pi.setConfigOption(optionId, value);
			if (request !== activationSequence || get().activeSessionKey !== key) return;
			if (Array.isArray(next)) set({ configOptions: next });
			await get().refreshState();
		},

		async compact() {
			const { session, activeSessionKey: key } = get();
			if (session?.isCompacting) return;
			// Cover the click-to-IPC gap. Native events own the session once they arrive.
			const pending = session && !session.isStreaming ? { ...session, isCompacting: true } : null;
			if (pending) set({ session: pending });
			try {
				const outcome = await window.pi.compact();
				if (get().activeSessionKey === key) reportCompaction(outcome, get().pushNotice);
			} catch (error) {
				if (get().activeSessionKey === key) get().pushNotice("error", t("store.compactionFailed"), errorMessage(error));
			}
			if (get().activeSessionKey !== key) return;
			// Refusals can return without any lifecycle events.
			if (pending && get().session === pending) set({ session });
			await get().refreshState();
		},

		handleStatus(payload) {
			applyStatusUpdate(api, payload, startupRef);
		},

		handleStderr(line) {
			const clean = stripAnsi(line.line).trim();
			if (!clean) return;
			const label = t("store.upstreamError");
			const now = Date.now();
			const existing = [...get().notices]
				.reverse()
				.find((notice) => notice.level === "error" && notice.message === label && now - notice.timestamp < 5_000);
			if (!existing) {
				get().pushNotice("error", label, clean);
				return;
			}
			// Coalesce bursty subprocess stderr lines into one expandable toast instead of stacking cards.
			const lines = existing.detail ? existing.detail.split("\n") : [];
			if (!lines.includes(clean)) {
				lines.push(clean);
			}
			const cappedLines = lines.slice(-20);
			let detail = cappedLines.join("\n");
			if (detail.length > 2000) detail = detail.slice(-2000);
			set((state) => ({
				notices: state.notices.map((notice) =>
					notice.id === existing.id ? { ...notice, detail, timestamp: now } : notice,
				),
			}));
		},
	};
});
