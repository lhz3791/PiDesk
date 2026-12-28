/** Startup follows work in progress and otherwise leaves saved history in the rail. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
	AgentEvent,
	PiStatusPayload,
	SessionState,
	SessionSummary,
	StartOptions,
} from "../src/shared/protocol/types";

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
	onEvent: vi.fn<(listener: (event: AgentEvent) => void) => () => void>(),
	onExtensionUi: vi.fn(() => () => {}),
	onStderr: vi.fn(() => () => {}),
	onRelaunch: vi.fn(),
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
	it.each([
		["codex", "Codex CLI"],
		["opencode", "OpenCode"],
	] as const)("does not show or launch Pi while starting %s", async (id, name) => {
		Object.assign(window, { __TAURI__: { core: {} } });
		bridge.getBootstrap.mockResolvedValue({
			cwd: "/w",
			sessions: [],
			platform: "linux",
			defaultHarness: id,
			runtimeMissing: true,
		});
		bridge.listSessions.mockResolvedValue([]);
		vi.resetModules();
		const { usePiStore } = await import("../src/renderer/src/app/store");
		const { visibleHarnessName } = await import("../src/renderer/src/app/session-harness");
		const names = new Set([visibleHarnessName(usePiStore.getState())]);
		expect(names).toEqual(new Set([undefined]));
		const stop = usePiStore.subscribe((state) => names.add(visibleHarnessName(state)));
		bridge.start.mockImplementationOnce(async () => {
			expect(visibleHarnessName(usePiStore.getState())).toBe(name);
			return { status: "ready", sessionKey: "fresh", state: sessionState(undefined) };
		});
		await usePiStore.getState().initialize();
		stop();
		expect(bridge.start).toHaveBeenCalledExactlyOnceWith({ cwd: "/w", harnessId: id });
		expect(names).toEqual(new Set([undefined, name]));
		expect(bridge.getProjectTrust).not.toHaveBeenCalled();
		const { canQuickCommit } = await import("../src/renderer/src/app/session-harness");
		const state = usePiStore.getState();
		expect(canQuickCommit(state)).toBe(false);
		const ready = {
			...state,
			activeCapabilities: { ...state.activeCapabilities, quickCommit: true },
			session: {
				...sessionState(undefined),
				model: {
					id: "test",
					provider: "local",
					name: "Test",
					api: id,
					reasoning: false,
					input: ["text"],
					contextWindow: 1000,
					maxTokens: 100,
				},
			},
		};
		expect(canQuickCommit(ready)).toBe(true);
		expect(canQuickCommit({ ...ready, runtimeMissing: true })).toBe(false);
		expect(canQuickCommit({ ...ready, activeCapabilities: { ...ready.activeCapabilities, quickCommit: false } })).toBe(
			false,
		);
		expect(usePiStore.getState()).toMatchObject({ status: "ready", activeHarness: id, runtimeMissing: false });
	});

	it("names the requested kernel when the startup error does not name one", async () => {
		const store = await initializeWith([]);
		bridge.start.mockRejectedValueOnce(new Error("ACP harness executable missing"));
		await store.getState().start({ cwd: "/w", harnessId: "codex" });
		expect(store.getState().statusMessage).toContain("Codex CLI");
		expect(store.getState().notices.at(-1)?.message).toContain("Codex CLI");
	});

	it("clears Pi project trust when joining an already running OpenCode session", async () => {
		const store = await initializeWith([]);
		store.setState({ trustNotice: { cwd: "/w", saved: null, needsDecision: true, sessionOnly: true } });
		const sessionPath = "acp://opencode/live";
		await store.getState().handleSessionOpen({
			status: "ready",
			sessionPath,
			sessionKey: "oc",
			cwd: "/w",
			state: sessionState(sessionPath),
		});
		expect(store.getState()).toMatchObject({ activeHarness: "opencode", trustNotice: null });
	});

	it("uses the split pane's own kernel for startup and status errors", async () => {
		const store = await initializeWith([]);
		const path = "acp://opencode/split";
		const failure = {
			status: "error" as const,
			message: "executable missing",
			sessionKey: "oc-split",
			sessionPath: path,
		};
		Object.assign(window.pi, { openBackground: vi.fn(async () => failure), retainSessions: vi.fn(async () => {}) });
		await store.getState().addSplitPane(path);
		expect(store.getState().activeHarness).toBe("pi");
		expect(store.getState().extraPanes[0]?.message).toContain("OpenCode");
		store.getState().handleSplitStatus({ ...failure, message: "Could not start ACP harness" });
		expect(store.getState().extraPanes[0]?.message).toContain("OpenCode");
	});

	it("uses the running session's harness from the first bootstrap update", async () => {
		const path = "acp://opencode/example";
		const activeView = { status: "ready", sessionKey: "peer", sessionPath: path, state: sessionState(path) };
		bridge.getBootstrap.mockResolvedValue({
			cwd: "/w",
			sessions: [],
			platform: "linux",
			defaultHarness: "codex",
			activeView,
		});
		bridge.listSessions.mockResolvedValue([]);
		vi.resetModules();
		const { usePiStore } = await import("../src/renderer/src/app/store");
		const names = new Set<string>();
		const stop = usePiStore.subscribe((state) => names.add(state.activeHarness));
		await usePiStore.getState().initialize();
		stop();
		expect(names).toEqual(new Set(["opencode"]));
		expect(bridge.start).not.toHaveBeenCalled();
	});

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

	it("opens a streaming row from an older host and keeps its running dot", async () => {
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
		expect(bridge.start).toHaveBeenCalledExactlyOnceWith({ cwd: "/w", sessionPath: older.path });
		expect(usePiStore.getState().activePath).toBe(older.path);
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

describe.each([
	["pi", "/live.jsonl"],
	["opencode", "acp://opencode/live"],
	["codex", "acp://codex/live"],
] as const)("%s launch", (id, sessionPath) => {
	const target = { cwd: "/other", sessionPath };
	const live: PiStatusPayload = {
		...target,
		status: "ready",
		sessionKey: "live",
		state: { ...sessionState(sessionPath), isStreaming: true },
		transcript: [{ role: "user", content: "working", timestamp: 1 }],
	};
	const idle = { status: "ready", sessionKey: "idle", sessionPath: newest.path, state: sessionState(newest.path) };

	async function launch(options: object) {
		bridge.getBootstrap.mockResolvedValue({
			cwd: "/w",
			sessions: [newest],
			activeView: idle,
			platform: "linux",
			workspaces: ["/w", "/other"].map((cwd) => ({ key: cwd, cwd, label: cwd })),
			...options,
		});
		bridge.listSessions.mockResolvedValue([]);
		vi.resetModules();
		const { usePiStore } = await import("../src/renderer/src/app/store");
		await usePiStore.getState().initialize();
		return usePiStore;
	}

	it("opens the live project even before its first row is listed and when the default is unavailable", async () => {
		Object.assign(window, { __TAURI__: { core: {} } });
		bridge.start.mockResolvedValueOnce(live);
		const store = await launch({
			startupSession: target,
			runningSessions: [sessionPath],
			defaultHarness: id === "pi" ? "codex" : "pi",
			runtimeMissing: id !== "pi",
		});
		expect(bridge.start).toHaveBeenCalledExactlyOnceWith(target);
		expect(store.getState()).toMatchObject({
			activeSessionKey: "live",
			activeWorkspaceKey: "/other",
			activeHarness: id,
			activePath: sessionPath,
			session: { isStreaming: true },
			items: [{ text: "working" }],
		});
	});

	it("falls back to the default kernel if the run disappears during startup", async () => {
		const fallback = id === "pi" ? "opencode" : "pi";
		bridge.start.mockRejectedValueOnce(new Error("Session is gone"));
		const store = await launch({ defaultHarness: fallback, startupSession: target });
		expect(bridge.start).toHaveBeenCalledTimes(2);
		expect(bridge.start).toHaveBeenLastCalledWith({ cwd: "/w", ...(fallback === "pi" ? {} : { harnessId: fallback }) });
		expect(store.getState()).toMatchObject({ status: "ready", activeHarness: fallback, items: [] });
	});

	it("keeps an already selected run without opening it twice", async () => {
		const store = await launch({ startupSession: target, activeView: live });
		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState()).toMatchObject({ activeHarness: id, activeSessionKey: "live" });
	});

	it("keeps events received while the desktop is loading its active view", async () => {
		const delta = (eventSeq: number, delta: string): AgentEvent => ({
			type: "message_update",
			sessionKey: "live",
			sessionPath,
			eventSeq,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta },
		});
		bridge.getBootstrap.mockImplementationOnce(async () => {
			const receive = bridge.onEvent.mock.calls[0]?.[0];
			receive?.(delta(1, "duplicate"));
			receive?.(delta(2, " two"));
			return {
				cwd: "/w",
				sessions: [],
				startupSession: target,
				activeView: { ...live, liveReplay: { through: 1, events: [delta(1, "one")] } },
			};
		});
		const store = await launch({});
		expect(store.getState().streaming?.thinking).toBe("one two");
		expect(bridge.start).not.toHaveBeenCalled();
	});

	it("opens a blank in the default kernel when only idle history remains", async () => {
		const store = await launch({ defaultHarness: id, startupSession: null, runningSessions: [] });
		expect(bridge.start).toHaveBeenCalledExactlyOnceWith({ cwd: "/w", ...(id === "pi" ? {} : { harnessId: id }) });
		expect(store.getState()).toMatchObject({ activeHarness: id, activePath: undefined, items: [] });
	});

	it("switches a hidden window to the run and opens a blank on the next idle relaunch", async () => {
		const store = await launch({ defaultHarness: id, startupSession: null });
		const relaunch = bridge.onRelaunch.mock.calls[0]![0];
		const switchSession = vi.fn().mockResolvedValue(live);
		const newSession = vi
			.fn()
			.mockResolvedValue({ status: "ready", sessionKey: "fresh", state: sessionState(undefined) });
		Object.assign(window.pi, { switchSession, newSession });
		relaunch(target);
		await vi.waitFor(() => expect(store.getState().activeSessionKey).toBe("live"));
		store.getState().openPreview("readme.md");
		relaunch(target);
		expect(store.getState().previewPath).toBeNull();
		expect(switchSession).toHaveBeenCalledExactlyOnceWith(sessionPath, "/other");
		store.getState().handleEvent({ type: "agent_settled", sessionKey: "live", sessionPath });
		relaunch(null);
		await vi.waitFor(() => expect(store.getState().activeSessionKey).toBe("fresh"));
		expect(store.getState().items).toEqual([]);
	});
});
