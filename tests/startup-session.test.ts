/**
 * Startup session selection.
 *
 * Launching the app opens a blank conversation in the folder it reopens, so the
 * first thing on screen takes a prompt; the conversations that folder holds stay
 * one click away in the rail. The exception is a view another window already
 * opened — a second window joins it instead of starting a chat of its own.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PiStatusPayload, SessionState, SessionSummary, StartOptions } from "../src/shared/protocol/types";

const newest: SessionSummary = {
	path: "/new.jsonl",
	id: "new",
	cwd: "/w",
	created: "2024-02-01T00:00:00Z",
	modified: "2024-02-02T00:00:00Z",
	messageCount: 4,
	firstMessage: "newest",
};

const older: SessionSummary = {
	path: "/old.jsonl",
	id: "old",
	cwd: "/w",
	created: "2024-01-01T00:00:00Z",
	modified: "2024-01-02T00:00:00Z",
	messageCount: 2,
	firstMessage: "older",
};

let openSessionPath: string | undefined;

function sessionState(sessionFile: string | undefined): SessionState {
	return {
		sessionId: sessionFile ?? "fresh",
		sessionFile,
		thinkingLevel: "off",
		isStreaming: false,
		isCompacting: false,
		autoCompactionEnabled: true,
		messageCount: 0,
		pendingMessageCount: 0,
	};
}

const bridge = {
	getBootstrap: vi.fn(),
	onStatus: vi.fn(() => () => {}),
	onEvent: vi.fn(() => () => {}),
	onExtensionUi: vi.fn(() => () => {}),
	onStderr: vi.fn(() => () => {}),
	onSessionOpen: vi.fn(() => () => {}),
	onSessionsChanged: vi.fn(() => () => {}),
	onUiSettings: vi.fn(() => () => {}),
	onBootstrapChanged: vi.fn(() => () => {}),
	onReconnected: vi.fn(() => () => {}),
	getProjectTrust: vi.fn(async () => null),
	resumeInterrupted: vi.fn(async () => undefined),
	wake: vi.fn(async () => true),
	start: vi.fn(async (options: StartOptions): Promise<PiStatusPayload> => {
		openSessionPath = options.sessionPath;
		// A deferred resume answers from the file: `starting` plus the stored
		// transcript, with the process left unbooted.
		if (options.defer) {
			return {
				status: "starting",
				sessionKey: "k-1",
				sessionPath: options.sessionPath,
				cwd: options.cwd,
				dormant: true,
				transcript: [],
			};
		}
		return {
			status: "ready",
			sessionKey: "k-1",
			sessionPath: options.sessionPath,
			cwd: options.cwd,
			state: sessionState(options.sessionPath),
		};
	}),
	getState: vi.fn(async () => sessionState(openSessionPath)),
	getAvailableModels: vi.fn(async () => []),
	getAvailableThinkingLevels: vi.fn(async () => []),
	getSessionStats: vi.fn(async () => null),
	getMessages: vi.fn(async () => []),
	listSessions: vi.fn(),
	getLiveSessions: vi.fn(async () => []),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	openSessionPath = undefined;
	bridge.onStatus.mockReturnValue(() => {});
	bridge.onEvent.mockReturnValue(() => {});
	bridge.onExtensionUi.mockReturnValue(() => {});
	bridge.getProjectTrust.mockResolvedValue(null);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.getMessages.mockResolvedValue([]);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.start.mockImplementation(async (options: StartOptions): Promise<PiStatusPayload> => {
		openSessionPath = options.sessionPath;
		if (options.defer) {
			return {
				status: "starting",
				sessionKey: "k-1",
				sessionPath: options.sessionPath,
				cwd: options.cwd,
				dormant: true,
				transcript: [],
			};
		}
		return {
			status: "ready",
			sessionKey: "k-1",
			sessionPath: options.sessionPath,
			cwd: options.cwd,
			state: sessionState(options.sessionPath),
		};
	});
	bridge.getState.mockImplementation(async () => sessionState(openSessionPath));
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

async function initializeWith(sessions: SessionSummary[]) {
	bridge.getBootstrap.mockResolvedValue({ cwd: "/w", sessions, platform: "linux" });
	bridge.listSessions.mockResolvedValue(sessions);
	vi.resetModules();
	const { usePiStore } = await import("../src/renderer/src/app/store");
	await usePiStore.getState().initialize();
	return usePiStore;
}

describe("startup session", () => {
	it("reserves a native blank without pi and resumes interrupted work once after wake", async () => {
		Object.assign(window, { __TAURI__: { core: {} } });
		const store = await initializeWith([newest, older]);
		expect(bridge.start).toHaveBeenCalledWith({ cwd: "/w", defer: true });
		expect(store.getState()).toMatchObject({ status: "starting", dormant: true, activeSessionKey: "k-1", items: [] });
		expect(store.getState().sessions).toEqual([newest, older]);
		expect(bridge.wake).not.toHaveBeenCalled();
		expect(bridge.getAvailableModels).not.toHaveBeenCalled();
		expect(bridge.getSessionStats).not.toHaveBeenCalled();
		expect(bridge.resumeInterrupted).not.toHaveBeenCalled();
		await Promise.all([store.getState().wake(), store.getState().wake()]);
		expect(bridge.wake).toHaveBeenCalledOnce();
		expect(bridge.resumeInterrupted).not.toHaveBeenCalled();
		const ready = { status: "ready" as const, sessionKey: "k-1", state: sessionState("/w/blank.jsonl") };
		store.getState().handleStatus(ready);
		store.getState().handleStatus(ready);
		expect(bridge.resumeInterrupted).toHaveBeenCalledOnce();
		expect(store.getState()).toMatchObject({ dormant: false, opening: null, blankSessionPath: "/w/blank.jsonl" });
	});

	it("starts a blank session instead of reopening the last conversation", async () => {
		const store = await initializeWith([newest, older]);

		expect(bridge.start).toHaveBeenCalledTimes(1);
		// No session file: the first prompt reserves one. The folder's existing
		// conversations are still listed in the rail and can be opened from there.
		expect(bridge.start).toHaveBeenCalledWith({ cwd: "/w" });
		expect(store.getState().activePath).toBeUndefined();
		expect(store.getState().session?.sessionFile).toBeUndefined();
		expect(store.getState().items).toEqual([]);
		// A fresh boot answers `ready`, so the composer takes a prompt at once rather
		// than holding it for a resume nobody woke.
		expect(store.getState().status).toBe("ready");
		expect(store.getState().dormant).toBe(false);
		// The unfinished runs are replayed only after the session and its listeners
		// are on screen, so their events reach the right transcript.
		expect(bridge.resumeInterrupted).toHaveBeenCalledTimes(1);
	});

	it("starts the same blank session whether or not the folder has history", async () => {
		const store = await initializeWith([]);

		expect(bridge.start).toHaveBeenCalledTimes(1);
		expect(bridge.start).toHaveBeenCalledWith({ cwd: "/w" });
		expect(store.getState().session?.sessionFile).toBeUndefined();
	});

	it("adopts the session another window already has open", async () => {
		const activeView: PiStatusPayload = {
			status: "ready",
			sessionKey: "k-peer",
			sessionPath: newest.path,
			cwd: "/w",
			state: sessionState(newest.path),
		};
		bridge.getBootstrap.mockResolvedValue({ cwd: "/w", sessions: [newest, older], platform: "linux", activeView });
		bridge.listSessions.mockResolvedValue([newest, older]);
		vi.resetModules();
		const { usePiStore } = await import("../src/renderer/src/app/store");

		await usePiStore.getState().initialize();

		// The peer owns the agent; a start here would move it away from the view
		// this window is supposed to mirror.
		expect(bridge.start).not.toHaveBeenCalled();
		expect(usePiStore.getState().activeSessionKey).toBe("k-peer");
		expect(usePiStore.getState().activePath).toBe(newest.path);
		expect(usePiStore.getState().status).toBe("ready");
	});

	it("keeps the running dots of the runs the old window left streaming", async () => {
		// A restart takes back an app that was still draining: its agents kept
		// streaming, and this renderer never saw the `agent_start` that would light
		// the row's dot. Main names the sessions that are still in flight.
		bridge.getBootstrap.mockResolvedValue({
			cwd: "/w",
			sessions: [newest, older],
			platform: "linux",
			runningSessions: [older.path],
		});
		bridge.listSessions.mockResolvedValue([newest, older]);
		vi.resetModules();
		const { usePiStore } = await import("../src/renderer/src/app/store");

		await usePiStore.getState().initialize();

		expect(usePiStore.getState().runningSessions).toEqual({ [older.path]: true });
	});

	it("adopts the running dots of the host a reconnect moved to", async () => {
		const store = await initializeWith([newest, older]);

		// Opening another connection (a remote host, or the same one again) keeps the
		// runs it already had; resetting the dots would hide them until they ended.
		await store.getState().handleBootstrapChanged({
			cwd: "/srv/app",
			workspaces: [],
			activeWorkspace: "/srv/app",
			sessions: [],
			archivedSessions: [],
			platform: "linux",
			runningSessions: ["/srv/app/streaming.jsonl"],
		});

		expect(store.getState().runningSessions).toEqual({ "/srv/app/streaming.jsonl": true });
	});

	it("follows a session another window opens without starting it again", async () => {
		const store = await initializeWith([newest, older]);
		expect(bridge.start).toHaveBeenCalledTimes(1);
		bridge.getState.mockResolvedValue(sessionState("/peer.jsonl"));

		await store.getState().handleSessionOpen({
			status: "ready",
			sessionKey: "k-peer",
			sessionPath: "/peer.jsonl",
			cwd: "/w",
			state: sessionState("/peer.jsonl"),
		});

		expect(bridge.start).toHaveBeenCalledTimes(1);
		expect(store.getState().activeSessionKey).toBe("k-peer");
		expect(store.getState().activePath).toBe("/peer.jsonl");
	});
});
