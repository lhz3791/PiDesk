/**
 * The deferred resume.
 *
 * A launch opens a blank conversation, but adopting another agent host — a peer
 * window switching hosts, a saved remote environment — reopens that host's newest
 * conversation without booting pi for it: the transcript comes from the file, the
 * pill says "standby", and the first interaction boots the process behind it.
 */
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BootstrapPayload, PiStatusPayload, SessionSummary, StartOptions } from "../src/shared/protocol/types";

const newest: SessionSummary = {
	path: "/srv/app/newest.jsonl",
	id: "newest",
	cwd: "/srv/app",
	created: "2024-02-01T00:00:00Z",
	modified: "2024-02-02T00:00:00Z",
	messageCount: 4,
	firstMessage: "newest",
};

const transcript = [
	{ role: "user" as const, content: [{ type: "text" as const, text: "yesterday's question" }], timestamp: 1 },
];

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
	start: vi.fn(),
	wake: vi.fn(async () => true),
	getState: vi.fn(),
	getAvailableModels: vi.fn(async () => []),
	getAvailableThinkingLevels: vi.fn(async () => []),
	getSessionStats: vi.fn(async () => null),
	listSessions: vi.fn(async () => [newest]),
	getLiveSessions: vi.fn(async () => []),
};

function stateOf(sessionFile: string) {
	return {
		sessionId: "newest",
		sessionFile,
		thinkingLevel: "off" as const,
		isStreaming: false,
		isCompacting: false,
		autoCompactionEnabled: true,
		messageCount: 4,
		pendingMessageCount: 0,
	};
}

/** The answer a deferred open gets: the file's transcript, no process. */
function dormantAnswer(options: StartOptions): PiStatusPayload {
	return {
		status: "starting",
		sessionKey: "k-dormant",
		sessionPath: options.sessionPath,
		cwd: options.cwd,
		dormant: true,
		transcript,
	};
}

/** The answer a launch gets: a fresh session whose process is already up. */
function freshAnswer(options: StartOptions): PiStatusPayload {
	return {
		status: "ready",
		sessionKey: "k-fresh",
		sessionPath: "/w/fresh.jsonl",
		cwd: options.cwd,
		state: stateOf("/w/fresh.jsonl"),
	};
}

/** A host switch: another agent, whose newest conversation this window adopts. */
const adoptedHost: BootstrapPayload = {
	cwd: newest.cwd,
	workspaces: [],
	activeWorkspace: newest.cwd,
	sessions: [newest],
	archivedSessions: [],
	platform: "linux",
};

beforeEach(() => {
	vi.resetModules();
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.onStatus.mockReturnValue(() => () => {});
	bridge.onEvent.mockReturnValue(() => () => {});
	bridge.onExtensionUi.mockReturnValue(() => () => {});
	bridge.getProjectTrust.mockResolvedValue(null);
	bridge.listSessions.mockResolvedValue([newest]);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.wake.mockResolvedValue(true);
	bridge.start.mockImplementation(async (options: StartOptions) =>
		options.defer ? dormantAnswer(options) : freshAnswer(options),
	);
	bridge.getState.mockResolvedValue(stateOf(newest.path));
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

/** Launches the app into a blank chat, then moves it to another agent host. */
async function adoptHost() {
	bridge.getBootstrap.mockResolvedValue({ cwd: "/w", sessions: [], platform: "linux" });
	const { usePiStore } = await import("../src/renderer/src/app/store");
	await usePiStore.getState().initialize();
	// The launch itself opened a blank session of its own.
	expect(bridge.start).toHaveBeenLastCalledWith({ cwd: "/w" });
	await usePiStore.getState().handleBootstrapChanged(adoptedHost);
	return usePiStore;
}

describe("deferred resume", () => {
	it("puts the stored transcript on screen without booting pi", async () => {
		const store = await adoptHost();

		expect(bridge.start).toHaveBeenLastCalledWith({ cwd: newest.cwd, sessionPath: newest.path, defer: true });
		expect(bridge.wake).not.toHaveBeenCalled();
		const state = store.getState();
		// The conversation is readable at once, from the file the answer carried.
		expect(state.items.map((item) => item.kind)).toEqual(["user"]);
		expect(state.dormant).toBe(true);
		expect(state.status).toBe("starting");
		// The open never settled: the send stays held until the boot reports ready.
		expect(state.opening).not.toBeNull();
	});

	it("boots the process once on wake and lets the ready status settle the open", async () => {
		const store = await adoptHost();

		await store.getState().wake();
		await store.getState().wake();
		expect(bridge.wake).toHaveBeenCalledTimes(1);
		expect(store.getState().dormant).toBe(false);

		// The boot's readiness is what unlocks the composer and fills the state.
		store.getState().handleStatus({
			status: "ready",
			sessionKey: "k-dormant",
			sessionPath: newest.path,
			state: stateOf(newest.path),
		});
		const state = store.getState();
		expect(state.status).toBe("ready");
		expect(state.dormant).toBe(false);
		expect(state.opening).toBeNull();
		expect(state.session?.sessionFile).toBe(newest.path);
	});

	it("wakes on the first pointer or key press, not on scrolling", async () => {
		await adoptHost();
		// The wiring is a source rule: App listens for pointerdown and keydown
		// while dormant — wheel events (reading the transcript) are deliberately
		// absent, or merely scrolling would cost a pi process.
		const source = readFileSync("src/renderer/src/app/App.tsx", "utf8");
		const effect = source.slice(source.indexOf("if (!dormant) return;"));
		expect(effect).toContain('addEventListener("pointerdown"');
		expect(effect).toContain('addEventListener("keydown"');
		expect(effect).not.toContain('addEventListener("wheel"');
	});

	it("lets a first press on new session replace the resume instead of waking it", async () => {
		await adoptHost();
		const app = readFileSync("src/renderer/src/app/App.tsx", "utf8");
		const group = readFileSync("src/renderer/src/features/sessions/components/ProjectGroup.tsx", "utf8");
		// The press starts a session of its own, so the wake must stand aside: booting
		// the resume here would leave two sessions behind the one press.
		const effect = app.slice(app.indexOf("if (!dormant) return;"));
		expect(effect).toContain("if (pressesNewSession(event)) return;");
		// The shortcut supersedes the resume the same way, in both handlers.
		expect(app).toContain('meta && event.key.toLowerCase() === "n"');
		// Every folder row marks its new-session action for the same hook.
		expect(group).toContain('data-new-session="true"');
	});

	it("labels the dormant pill in both languages", async () => {
		const { translate } = await import("../src/renderer/src/i18n/messages");
		expect(translate("zh", "status.dormant")).toBe("待命");
		expect(translate("en", "status.dormant")).toBe("standby");
	});
});
