/**
 * Session activation, bootstrap adoption, and workspace-view switching helpers
 * shared by `app/store.ts`.
 */
import { DEFAULT_PI_CAPABILITIES, harnessOfSession } from "@shared/domain/harness";
import { errorMessage } from "@shared/domain/errors";
import { isPiMissingError } from "@shared/domain/runtime";
import type { BootstrapPayload, PiStatusPayload } from "@shared/protocol/types";

import { t } from "../i18n";
import { clearDetailsCache, invalidateDetailsCache } from "./details-cache";
import { beginPreviewRead } from "./preview-sequence";
import { useUiStore } from "./settings-store";
import type { StoreApi } from "./store-api";
import type { PiStore } from "./store-types";
import { emptyWorkspaceView, keyForCwd } from "../features/workspace/model";
import { captureView, fieldsOf, viewsOf } from "../features/workspace/lib/views";
import { presentError } from "../shared/lib/error-display";
import { lastPathSegment } from "../shared/lib/path";
import { runningSessionsFrom, withoutFinished } from "../features/sessions/state";
import { splitOrderAfterOpen } from "../features/split/model";
import { latestSessionPath } from "../features/sessions/model";
import {
	applyStoredTranscript,
	captureSession,
	discardSessionReplay,
	forgetAllSessions,
	forgetSessionKey,
	getPathSnapshot,
	markSessionUsed,
} from "../features/chat/buffers";

/** The status fields of a payload, as a store patch. */
export function statusFields(payload: PiStatusPayload): Pick<PiStore, "status" | "statusMessage" | "statusStderr"> {
	return { status: payload.status, statusMessage: payload.message, statusStderr: payload.stderr };
}

/** Store patch applied when pi CLI is not installed on this machine. */
export function missingRuntimePatch(checked = false): Partial<PiStore> {
	return {
		status: "error",
		statusMessage: undefined,
		statusStderr: undefined,
		runtimeMissing: true,
		checkingRuntime: false,
		runtimeCheckFailed: checked,
		dormant: false,
		opening: null,
		openingPreview: null,
		trustNotice: null,
	};
}

const CLOSED_PREVIEW: Pick<
	PiStore,
	"previewPath" | "diffChange" | "diffCommit" | "commitFiles" | "commitFilesFailed" | "commitFile" | "sessionPreview"
> = {
	previewPath: null,
	diffChange: null,
	diffCommit: null,
	commitFiles: null,
	commitFilesFailed: false,
	commitFile: null,
	sessionPreview: null,
};

/** Switches the active workspace without starting pi so files, git and history remain browsable offline. */
export function adoptOfflineWorkspace(api: StoreApi, cwd: string): void {
	const { get, set } = api;
	beginPreviewRead();
	set({ ...adoptWorkspaceState(get(), cwd), ...missingRuntimePatch(false), cwd, ...CLOSED_PREVIEW });
}

/** Brings the onboarding guide back to the foreground without spawning a doomed pi start. */
export async function focusSetupGuide(api: StoreApi, cwd?: string): Promise<void> {
	const { get, set } = api;
	if (cwd && cwd !== get().cwd) {
		const key = keyForCwd(get().workspaces, cwd);
		if (key) {
			await get().focusWorkspace(key);
			return;
		}
	}
	beginPreviewRead();
	set(CLOSED_PREVIEW);
}

export async function openWorkspaceSession({ get }: StoreApi, key: string, path: string): Promise<void> {
	const state = get();
	const view = state.workspaces[key];
	if (!view) return;
	const sameProject = key === state.activeWorkspaceKey;
	if (state.runtimeMissing && harnessOfSession({ path }) === "pi") {
		if (!sameProject) await state.focusWorkspace(key);
		const latest = get();
		const list = key === latest.activeWorkspaceKey ? latest.sessions : (latest.workspaces[key]?.sessions ?? []);
		const entry = list.find((item) => item.path === path);
		if (entry) await latest.previewSession(entry, undefined, { readOnly: true });
		return;
	}
	if (sameProject) return state.switchSession(path);
	await state.switchSession(path, { cwd: view.cwd });
	// Show the live row even when the other project was left on its archive.
	if (get().activeWorkspaceKey === key && get().archiveOpen) get().closeArchive();
}

/** Handles a rejected `pi:start` call, routing missing-CLI errors to onboarding instead of raw toasts. */
export function handleStartFailure(api: StoreApi, error: unknown): void {
	const raw = errorMessage(error);
	if (isPiMissingError(raw)) {
		api.set(missingRuntimePatch(api.get().checkingRuntime));
		return;
	}
	const presented = presentError(raw);
	if (!presented) {
		api.set({ opening: null, openingPreview: null });
		return;
	}
	api.set({
		...statusFields({ status: "error", message: presented.message, stderr: presented.detail }),
		runtimeMissing: false,
		checkingRuntime: false,
		runtimeCheckFailed: false,
		opening: null,
		openingPreview: null,
	});
	api.get().pushNotice("error", presented.message, presented.detail);
}

/** Boots the pi process behind a dormant resume; a no-op once one is booting. */
export async function wakeDormantSession(api: StoreApi): Promise<void> {
	if (!api.get().dormant) return;
	api.set({ dormant: false });
	try {
		await window.pi.wake();
	} catch (error) {
		api.get().pushNotice("error", t("store.wakeFailed"), errorMessage(error));
	}
}

/** Re-probes for a newly installed pi CLI and boots the active workspace when found. */
export async function retryPiRuntime(api: StoreApi): Promise<boolean> {
	const { get, set } = api;
	if (get().checkingRuntime || !get().cwd) return false;
	set({ checkingRuntime: true, runtimeCheckFailed: false });
	await get().start({ cwd: get().cwd, sessionPath: get().activePath });
	const ok = !get().runtimeMissing && get().status !== "error";
	set({ checkingRuntime: false });
	if (ok) get().pushNotice("success", t("setup.detected"));
	return ok;
}

/** Applies updated model-provider files, restarting pi only when a runtime is installed. */
export async function applyModelProvidersConfig(api: StoreApi): Promise<void> {
	const { get } = api;
	const harnessId = get().activeHarness;
	if (harnessId === "pi" && get().runtimeMissing) {
		get().pushNotice("info", t("provider.savedOffline"));
		return;
	}
	if (get().session?.isStreaming || Object.values(get().runningSessions).some(Boolean)) {
		get().pushNotice("warning", t("provider.applyBusy"));
		return;
	}
	invalidateDetailsCache();
	await get().start({
		cwd: get().cwd,
		sessionPath: get().activePath,
		restart: true,
		...(harnessId !== "pi" ? { harnessId } : {}),
	});
}

export function workspaceBlank(state: PiStore, cwd: string): string | undefined {
	if (cwd === state.cwd) return state.blankSessionPath;
	const key = keyForCwd(state.workspaces, cwd);
	return key ? state.workspaces[key]?.blankSessionPath : undefined;
}

// Codex assigns an ID before there is a rollout. Ask the native registry to
// reuse the live blank or start another one atomically, even during a restart.
export function isCodexBlank(state: PiStore, cwd: string, path?: string): boolean {
	return !!path && path === workspaceBlank(state, cwd) && harnessOfSession({ path }) === "codex";
}

/** Switches the flat view to the workspace that owns `cwd`, saving the one on screen. */
export function adoptWorkspaceState(state: PiStore, cwd: string): Partial<PiStore> {
	const leaving = captureView(state);
	const views = leaving ? { ...state.workspaces, [state.activeWorkspaceKey]: leaving } : { ...state.workspaces };
	let key = keyForCwd(views, cwd);
	if (!key) {
		key = cwd;
		views[key] = emptyWorkspaceView({ key, cwd, label: lastPathSegment(cwd) });
	}
	const view = views[key]!;
	return {
		...fieldsOf(view),
		workspaces: views,
		workspaceOrder: state.workspaceOrder.includes(key) ? state.workspaceOrder : [...state.workspaceOrder, key],
		activeWorkspaceKey: key,
	};
}

/** Put a new bootstrap on screen and open its workspace. */
export async function adoptBootstrap(
	api: StoreApi,
	bootstrap: BootstrapPayload,
	onDeferredResume: (resume: { key: string; cwd: string }) => void,
): Promise<void> {
	const { get, set } = api;
	forgetAllSessions();
	clearDetailsCache();
	const activeWorkspaceKey = bootstrap.activeWorkspace ?? bootstrap.cwd;
	const list = bootstrap.workspaces ?? [];
	const archivedSessions = bootstrap.archivedSessions ?? [];
	set({
		bootstrap,
		harnesses: bootstrap.harnesses ?? [],
		cwd: bootstrap.cwd,
		workspaces: viewsOf(list, activeWorkspaceKey, bootstrap.sessions, archivedSessions),
		workspaceOrder: list.map((entry) => entry.key),
		activeWorkspaceKey,
		sessions: bootstrap.sessions,
		archivedSessions,
		activePath: undefined,
		activeSessionKey: undefined,
		session: null,
		opening: null,
		openingPreview: null,
		blankSessionPath: undefined,
		runningSessions: runningSessionsFrom(bootstrap.runningSessions),
		autoContinue: null,
		finishedSessions: {},
		sessionRates: {},
		pendingUi: [],
		mcpProblems: {},
		selection: null,
		selectionAnchor: null,
		archiveOpen: false,
		extraPanes: [],
		splitOrder: [],
		...CLOSED_PREVIEW,
		gitStatus: null,
		gitUnavailable: false,
		gitCommits: [],
		status: "starting",
		statusMessage: undefined,
		statusStderr: undefined,
		runtimeMissing: Boolean(bootstrap.runtimeMissing),
		checkingRuntime: false,
		runtimeCheckFailed: false,
		dormant: false,
		trustNotice: null,
	});
	get().resetTranscript();
	get().syncSplitRetention();
	const startupHarness = bootstrap.defaultHarness ?? useUiStore.getState().defaultHarness ?? "pi";
	if (bootstrap.runtimeMissing && startupHarness === "pi") {
		set(missingRuntimePatch(false));
		return;
	}
	if (startupHarness !== "pi") {
		await get().start({ cwd: bootstrap.cwd, harnessId: startupHarness });
		return;
	}
	const resume = latestSessionPath(bootstrap.sessions);
	await get().start({
		cwd: bootstrap.cwd,
		...(resume ? { sessionPath: resume, defer: true } : {}),
	});
	if (resume && get().status === "error") {
		await get().start({ cwd: bootstrap.cwd });
	} else if (resume && get().status !== "ready" && get().activeSessionKey) {
		onDeferredResume({ key: get().activeSessionKey!, cwd: bootstrap.cwd });
	}
}

/** Puts the answer of an open on screen in one canonical place. */
export async function commitOpen(
	api: StoreApi,
	answer: PiStatusPayload,
	options: {
		cwd: string;
		workspaceChanged: boolean;
		requestedPath?: string;
		fromSplit?: boolean;
		closeActive?: boolean;
	},
): Promise<void> {
	const { get, set } = api;
	const store = get();
	if (answer.status === "error") {
		if (isPiMissingError(answer.message)) {
			set(missingRuntimePatch(store.checkingRuntime));
			return;
		}
		const presented = presentError(answer.message, answer.stderr);
		if (!presented) {
			set({ opening: null, openingPreview: null });
			return;
		}
		set({
			...statusFields({ ...answer, message: presented.message, stderr: presented.detail }),
			runtimeMissing: false,
			checkingRuntime: false,
			runtimeCheckFailed: false,
			opening: null,
			openingPreview: null,
		});
		store.pushNotice("error", presented.message, presented.detail);
		return;
	}
	const promoted = store.extraPanes.find((pane) => pane.path === answer.sessionPath)?.view;
	const promotedView =
		promoted && (promoted.session || promoted.items.length > 0 || promoted.streaming) ? promoted : undefined;
	captureSession(store.activeSessionKey);
	beginPreviewRead();
	const fresh = !options.requestedPath ? answer.sessionPath : undefined;
	const nextHarness = answer.harnessId ?? "pi";
	const harnessChanged = nextHarness !== store.activeHarness;
	set({
		...statusFields(answer),
		runtimeMissing: false,
		checkingRuntime: false,
		runtimeCheckFailed: false,
		dormant: answer.dormant === true,
		...(options.workspaceChanged ? adoptWorkspaceState(store, options.cwd) : {}),
		activePath: answer.sessionPath,
		activeSessionKey: answer.sessionKey,
		activeHarness: nextHarness,
		activeCapabilities: answer.capabilities ?? DEFAULT_PI_CAPABILITIES,
		configOptions: answer.configOptions ?? answer.state?.configOptions ?? [],
		...(harnessChanged ? { models: [], stats: null, mcpProblems: {} } : {}),
		session: answer.state ?? null,
		opening: answer.status === "ready" ? null : store.opening,
		openingPreview: null,
		...CLOSED_PREVIEW,
		extraPanes: get().extraPanes.filter((pane) => pane.path !== answer.sessionPath),
		splitOrder: splitOrderAfterOpen(
			get().splitOrder,
			get().activePath,
			answer.sessionPath,
			options.closeActive ? "close" : options.fromSplit ? "focus" : "replace",
		),
		finishedSessions: withoutFinished(store.finishedSessions, answer.sessionPath),
		...(fresh ? { blankSessionPath: fresh } : {}),
		cwd: options.cwd,
	});
	get().syncSplitRetention();
	const needsLoad = get().activateSession(answer.sessionKey);
	if (promotedView) {
		discardSessionReplay(answer.sessionKey);
		set({
			...(answer.state || promotedView.session ? { session: answer.state ?? promotedView.session } : {}),
			items: promotedView.items,
			tools: promotedView.tools,
			streaming: promotedView.streaming,
		});
	} else if (answer.transcript) {
		applyStoredTranscript(answer.transcript, needsLoad, {
			offset: answer.transcriptOffset,
			total: answer.transcriptTotal,
		});
	} else if (needsLoad && answer.status === "ready") {
		const cached = getPathSnapshot(answer.sessionPath);
		if (cached) {
			set({
				items: cached.items,
				tools: cached.tools,
				transcriptOffset: cached.transcriptOffset,
				transcriptTotal: cached.transcriptTotal,
				loadingEarlier: false,
			});
		}
		void get().loadTranscript();
	}
	if (answer.status === "ready") {
		const needsSessions =
			options.workspaceChanged ||
			!options.requestedPath ||
			!answer.sessionPath ||
			!get().sessions.some((entry) => entry.path === answer.sessionPath);
		await Promise.all([get().refreshDetails(), ...(needsSessions ? [get().refreshSessions()] : [])]);
	}
}

/** A rejected open: nothing moved, so only the banner presents it. */
export function reportOpenFailure(api: StoreApi, message: string, detail?: string): void {
	const presented = presentError(message, detail);
	if (presented) api.get().pushNotice("error", presented.message, presented.detail);
	api.set({ opening: null, openingPreview: null });
}

/** Attaches window.pi bridge listeners once per renderer lifecycle. */
export function attachBridgeListeners(get: () => PiStore): void {
	const bridge = window.pi;
	bridge.onStatus((payload) => get().handleStatus(payload));
	bridge.onEvent((event) => get().handleEvent(event));
	bridge.onExtensionUi((request) => get().handleExtensionUi(request));
	bridge.onStderr((line) => get().handleStderr(line));
	bridge.onSessionOpen((payload) => void get().handleSessionOpen(payload));
	bridge.onSessionsChanged((payload) => {
		if (!payload?.cwd) {
			void get().refreshSessions();
			return;
		}
		const key = keyForCwd(get().workspaces, payload.cwd);
		if (!key) {
			void get().refreshWorkspaceList();
			return;
		}
		if (key === get().activeWorkspaceKey) void get().refreshSessions();
		else void get().refreshWorkspaceSessions(key);
	});
	bridge.onBootstrapChanged((bootstrap) => void get().handleBootstrapChanged(bootstrap));
}

export interface StartupResumeRef {
	resume: { key: string; cwd: string } | undefined;
	fallbackUsed: boolean;
}

/** Handles `pi:status` updates for both active and background/split processes. */
export function applyStatusUpdate(api: StoreApi, payload: PiStatusPayload, startupRef: StartupResumeRef): void {
	const { get, set } = api;
	if (payload.cwd) {
		const workspaceKey = keyForCwd(get().workspaces, payload.cwd);
		if (!workspaceKey && payload.status === "ready") void get().refreshWorkspaceList();
		if (
			workspaceKey &&
			workspaceKey !== get().activeWorkspaceKey &&
			(payload.status === "ready" || payload.status === "stopped" || payload.status === "error")
		) {
			void get().refreshWorkspaceSessions(workspaceKey);
		}
	}
	const active = !payload.sessionKey || payload.sessionKey === get().activeSessionKey;
	const startup = startupRef.resume;
	if (startup && payload.sessionKey === startup.key && payload.status === "ready") startupRef.resume = undefined;
	if (payload.sessionPath && (payload.status === "stopped" || payload.status === "error")) {
		set((state) => ({ runningSessions: { ...state.runningSessions, [payload.sessionPath!]: false } }));
		markSessionUsed(payload.sessionPath);
	}
	if (payload.sessionKey && (payload.status === "stopped" || payload.status === "error")) {
		set((state) => ({
			pendingUi: state.pendingUi.filter((req) => req.sessionKey !== payload.sessionKey),
		}));
	}
	if (payload.status === "stopped" && payload.sessionKey && !active) forgetSessionKey(payload.sessionKey);
	if (!active) {
		get().handleSplitStatus(payload);
		if (startup && payload.sessionKey === startup.key && (payload.status === "error" || payload.status === "stopped")) {
			startupRef.resume = undefined;
		}
		return;
	}
	const recovering = get().status === "reconnecting";
	if (payload.status === "error" && isPiMissingError(payload.message)) {
		set({ ...missingRuntimePatch(get().checkingRuntime), autoContinue: null });
		return;
	}
	const presentedError = payload.status === "error" ? presentError(payload.message, payload.stderr) : undefined;
	if (payload.status === "error" && !presentedError) {
		set({ opening: null, openingPreview: null });
		return;
	}
	const statusPayload = presentedError
		? { ...payload, message: presentedError.message, stderr: presentedError.detail }
		: payload;
	set({
		...statusFields(statusPayload),
		...(payload.status === "ready" || payload.status === "error"
			? { runtimeMissing: false, checkingRuntime: false, runtimeCheckFailed: false }
			: {}),
		dormant: false,
		...(payload.status === "stopped" || payload.status === "error" ? { autoContinue: null } : {}),
		...(payload.state ? { session: payload.state, activePath: payload.state.sessionFile ?? get().activePath } : {}),
		...(payload.harnessId ? { activeHarness: payload.harnessId } : {}),
		...(payload.capabilities ? { activeCapabilities: payload.capabilities } : {}),
		...((payload.configOptions ?? payload.state?.configOptions)
			? { configOptions: payload.configOptions ?? payload.state?.configOptions }
			: {}),
		...(payload.status === "ready" && !get().activePath && payload.state?.messageCount === 0
			? { blankSessionPath: payload.state.sessionFile }
			: {}),
		...(payload.status === "ready" || payload.status === "error" || payload.status === "stopped"
			? { opening: null, openingPreview: null }
			: {}),
	});
	if (payload.status === "reconnecting") {
		get().pushNotice("warning", t("store.reconnecting"), payload.message);
	} else if (payload.status === "ready" && recovering) {
		get().pushNotice("info", t("store.recovered"));
	} else if (payload.status === "stopped" && recovering) {
		get().pushNotice("warning", t("store.recoveryFailed"), payload.message);
	}
	if (presentedError) {
		get().pushNotice("error", presentedError.message, presentedError.detail);
	}
	if (startup && payload.sessionKey === startup.key && payload.status === "error") {
		startupRef.resume = undefined;
		if (!startupRef.fallbackUsed) {
			startupRef.fallbackUsed = true;
			void get().start({ cwd: startup.cwd });
		}
	}
	if (payload.status === "ready") {
		void get().refreshDetails();
		void get().refreshSessions();
	}
}
