/**
 * Session activation, bootstrap adoption, and workspace-view switching helpers
 * shared by `app/store.ts`.
 */
import type { BootstrapPayload, PiStatusPayload } from "@shared/protocol/types";

import { t } from "../i18n";
import { beginPreviewRead } from "./preview-sequence";
import type { StoreApi } from "./store-api";
import type { PiStore } from "./store-types";
import { emptyWorkspaceView, keyForCwd } from "../features/workspace/model";
import { captureView, fieldsOf, viewsOf } from "../features/workspace/lib/views";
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
	markSessionUsed,
} from "../features/chat/buffers";

/** The status fields of a payload, as a store patch. */
export function statusFields(payload: PiStatusPayload): Pick<PiStore, "status" | "statusMessage" | "statusStderr"> {
	return { status: payload.status, statusMessage: payload.message, statusStderr: payload.stderr };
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
		activePath: undefined,
		activeSessionKey: undefined,
		session: null,
		opening: null,
		blankSessionPath: undefined,
		runningSessions: runningSessionsFrom(bootstrap.runningSessions),
		autoContinue: null,
		finishedSessions: {},
		sessionRates: {},
		selection: null,
		selectionAnchor: null,
		archiveOpen: false,
		extraPanes: [],
		splitOrder: [],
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
		status: "starting",
		statusMessage: undefined,
		statusStderr: undefined,
		dormant: false,
		trustNotice: null,
	});
	get().resetTranscript();
	get().syncSplitRetention();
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
		set({ ...statusFields(answer), opening: null });
		if (answer.message) store.pushNotice("error", answer.message, answer.stderr);
		return;
	}
	const promoted = store.extraPanes.find((pane) => pane.path === answer.sessionPath)?.view;
	const promotedView =
		promoted && (promoted.session || promoted.items.length > 0 || promoted.streaming) ? promoted : undefined;
	captureSession(store.activeSessionKey);
	beginPreviewRead();
	const fresh = !options.requestedPath ? answer.sessionPath : undefined;
	set({
		...statusFields(answer),
		dormant: answer.dormant === true,
		...(options.workspaceChanged ? adoptWorkspaceState(store, options.cwd) : {}),
		activePath: answer.sessionPath,
		activeSessionKey: answer.sessionKey,
		session: answer.state ?? null,
		opening: answer.status === "ready" ? null : store.opening,
		previewPath: null,
		diffChange: null,
		diffCommit: null,
		commitFiles: null,
		commitFilesFailed: false,
		commitFile: null,
		sessionPreview: null,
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
	} else if (answer.transcript) applyStoredTranscript(answer.transcript, needsLoad);
	else if (needsLoad && answer.status === "ready") void get().loadTranscript();
	if (answer.status === "ready") {
		await Promise.all([get().refreshDetails(), get().refreshSessions()]);
	}
}

/** A rejected open: nothing moved, so only the banner presents it. */
export function reportOpenFailure(api: StoreApi, message: string, detail?: string): void {
	api.get().pushNotice("error", message, detail);
	api.set({ opening: null });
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
	if (payload.status === "stopped" && payload.sessionKey && !active) forgetSessionKey(payload.sessionKey);
	if (!active) {
		get().handleSplitStatus(payload);
		if (startup && payload.sessionKey === startup.key && (payload.status === "error" || payload.status === "stopped")) {
			startupRef.resume = undefined;
		}
		return;
	}
	const recovering = get().status === "reconnecting";
	set({
		...statusFields(payload),
		dormant: false,
		...(payload.status === "stopped" || payload.status === "error" ? { autoContinue: null } : {}),
		...(payload.state ? { session: payload.state, activePath: payload.state.sessionFile ?? get().activePath } : {}),
		...(payload.status === "ready" && !get().activePath && payload.state?.messageCount === 0
			? { blankSessionPath: payload.state.sessionFile }
			: {}),
		...(payload.status === "ready" || payload.status === "error" || payload.status === "stopped"
			? { opening: null }
			: {}),
	});
	if (payload.status === "reconnecting") {
		get().pushNotice("warning", t("store.reconnecting"), payload.message);
	} else if (payload.status === "ready" && recovering) {
		get().pushNotice("info", t("store.recovered"));
	} else if (payload.status === "stopped" && recovering) {
		get().pushNotice("warning", t("store.recoveryFailed"), payload.message);
	}
	if (payload.status === "error" && payload.message) {
		get().pushNotice("error", payload.message, payload.stderr);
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
