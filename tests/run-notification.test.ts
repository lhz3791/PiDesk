/**
 * "Work finished" system notification.
 *
 * Every run that settles on its own is reported to the OS, including the runs of
 * background sessions (that is exactly the case where the user is not looking at
 * the app). Aborted runs stay silent, and replaying the events buffered while a
 * session was in the background must not report the same run twice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent, PiStatusPayload, SessionSummary, StartupSession } from "../src/shared/protocol/types";
import { sessionState } from "./helpers/session";
import { emptyWorkspaceView } from "../src/renderer/src/features/workspace/model";

const summaries: SessionSummary[] = [
	{
		path: "/a.jsonl",
		id: "a",
		cwd: "/w",
		created: "",
		modified: "2024-01-02T00:00:00Z",
		messageCount: 1,
		firstMessage: "fix the build",
	},
	{
		path: "/b.jsonl",
		id: "b",
		cwd: "/w",
		created: "",
		modified: "2024-01-01T00:00:00Z",
		messageCount: 1,
		firstMessage: "write the docs",
	},
];

function ready(key: string, file: string): PiStatusPayload {
	return { status: "ready", sessionKey: key, sessionPath: file, cwd: "/w" };
}

const settleA: AgentEvent = { type: "agent_settled", sessionKey: "k-a", sessionPath: "/a.jsonl", cwd: "/w" };
const settleB: AgentEvent = { type: "agent_settled", sessionKey: "k-b", sessionPath: "/b.jsonl" };

const bridge = {
	notify: vi.fn(),
	switchSession: vi.fn(),
	getState: vi.fn(),
	getMessages: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	listSessions: vi.fn(),
	getLiveSessions: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.notify.mockResolvedValue(undefined);
	bridge.getState.mockResolvedValue(sessionState("/a.jsonl"));
	bridge.getMessages.mockResolvedValue([]);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	bridge.listSessions.mockResolvedValue(summaries);
	bridge.getLiveSessions.mockResolvedValue([]);
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

async function freshStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	store.setState({
		cwd: "/w",
		activeSessionKey: "k-a",
		status: "ready",
		session: sessionState("/a.jsonl"),
		items: [
			{ id: "u1", kind: "user", text: "fix the build", timestamp: 1 },
			{ id: "a1", kind: "assistant", text: "Done.", timestamp: 2 },
			{ id: "u2", kind: "user", text: "now run the tests", timestamp: 3 },
		],
		sessions: summaries,
		notices: [],
	});
	return store;
}

/** Puts the UI on B, which captures the snapshot of A. */
async function switchedToB(store: Awaited<ReturnType<typeof freshStore>>) {
	bridge.switchSession.mockResolvedValue(ready("k-b", "/b.jsonl"));
	bridge.getState.mockImplementation(async () =>
		sessionState(store.getState().activeSessionKey === "k-b" ? "/b.jsonl" : "/a.jsonl"),
	);
	await store.getState().switchSession("/b.jsonl");
}

describe("run completion notification", () => {
	it("names the project once more than one folder is open", async () => {
		const store = await freshStore();
		store.setState({
			workspaceOrder: ["/w", "/x"],
			activeWorkspaceKey: "/w",
			workspaces: {
				"/w": { ...emptyWorkspaceView({ key: "/w", cwd: "/w", label: "w" }), sessions: summaries },
				"/x": emptyWorkspaceView({ key: "/x", cwd: "/x", label: "x" }),
			},
		});

		store.getState().handleEvent(settleA);

		// The prompt alone no longer says which project finished.
		expect(bridge.notify).toHaveBeenCalledWith({
			title: "Work finished · w",
			body: "now run the tests",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			cwd: "/w",
		});
	});

	it("quotes the latest question when the open session settles", async () => {
		const store = await freshStore();

		store.getState().handleEvent(settleA);

		expect(bridge.notify).toHaveBeenCalledTimes(1);
		expect(bridge.notify).toHaveBeenCalledWith({
			title: "Work finished",
			body: "now run the tests",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			cwd: "/w",
		});
	});

	it("does not quote a queued follow-up that has not started yet", async () => {
		const store = await freshStore();
		// `sendPrompt` inserts the prompt optimistically; `streaming` clears when pi
		// echoes it back, i.e. when its own run starts.
		store.setState((state) => ({
			items: [
				...state.items,
				{ id: "q1", kind: "user" as const, text: "and update the lockfile", timestamp: 4, streaming: true },
			],
		}));

		store.getState().handleEvent(settleA);

		expect(bridge.notify).toHaveBeenCalledWith({
			title: "Work finished",
			body: "now run the tests",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			cwd: "/w",
		});
	});

	it("stays silent for an aborted run", async () => {
		const store = await freshStore();

		store.getState().handleEvent({ ...settleA, aborted: true });

		expect(bridge.notify).not.toHaveBeenCalled();
	});

	it("quotes the latest question of a background session from its snapshot", async () => {
		const store = await freshStore();
		await switchedToB(store);

		store.getState().handleEvent(settleA);

		expect(bridge.notify).toHaveBeenCalledTimes(1);
		expect(bridge.notify).toHaveBeenCalledWith({
			title: "Work finished",
			body: "now run the tests",
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			cwd: "/w",
		});
	});

	it("notifies for a background session that was never snapshotted", async () => {
		const store = await freshStore();

		store.getState().handleEvent(settleB);

		expect(bridge.notify).toHaveBeenCalledTimes(1);
		// No view to quote: the sidebar list identifies it by its first message.
		expect(bridge.notify).toHaveBeenCalledWith({
			title: "Work finished",
			body: "write the docs",
			sessionKey: "k-b",
			sessionPath: "/b.jsonl",
		});
	});

	it("does not report the same run again when buffered events are replayed", async () => {
		const store = await freshStore();
		await switchedToB(store);

		// A settles while in the background: one notification, and its event is buffered.
		store.getState().handleEvent(settleA);
		expect(bridge.notify).toHaveBeenCalledTimes(1);

		bridge.switchSession.mockResolvedValue(ready("k-a", "/a.jsonl"));
		await store.getState().switchSession("/a.jsonl");

		expect(store.getState().activeSessionKey).toBe("k-a");
		expect(bridge.notify).toHaveBeenCalledTimes(1);
	});
});

describe.each([
	["pi", "/other/history.jsonl"],
	["opencode", "acp://opencode/history"],
	["codex", "acp://codex/history"],
] as const)("%s desktop notification clicks", (harnessId, sessionPath) => {
	it.each(["live", "reopened"])("selects the finished %s session in its own project", async (mode) => {
		const store = await freshStore();
		const { attachBridgeListeners } = await import("../src/renderer/src/app/store-lifecycle");
		const onRelaunch = vi.fn<(listener: (target: StartupSession | null) => void) => void>();
		Object.assign(window.pi, {
			onRelaunch,
			onStatus: vi.fn(),
			onEvent: vi.fn(),
			onExtensionUi: vi.fn(),
			onStderr: vi.fn(),
			onSessionOpen: vi.fn(),
			onSessionsChanged: vi.fn(),
			onBootstrapChanged: vi.fn(),
		});
		attachBridgeListeners({ get: store.getState, set: store.setState });
		const cwd = "/other";
		store.setState({
			activePath: "/a.jsonl",
			activeWorkspaceKey: "/w",
			workspaceOrder: ["/w", cwd],
			workspaces: {
				"/w": emptyWorkspaceView({ key: "/w", cwd: "/w", label: "w" }),
				[cwd]: emptyWorkspaceView({ key: cwd, cwd, label: "other" }),
			},
		});
		store.getState().handleEvent({ type: "agent_settled", sessionKey: "finished", sessionPath, cwd });
		const notification = bridge.notify.mock.calls[0]![0];
		const sessionKey = mode === "live" ? "finished" : "new-key";
		bridge.switchSession.mockResolvedValue({
			...ready(sessionKey, sessionPath),
			cwd,
			state: sessionState(sessionPath),
			transcript: [{ role: "user", content: "question", timestamp: 1 }],
		});
		bridge.getState.mockResolvedValue(sessionState(sessionPath));
		bridge.listSessions.mockResolvedValue([]);
		store.getState().openPreview("readme.md");
		onRelaunch.mock.calls[0]![0]({ cwd: notification.cwd, sessionPath: notification.sessionPath });
		await vi.waitFor(() => expect(store.getState().activeSessionKey).toBe(sessionKey));
		expect(bridge.switchSession).toHaveBeenCalledExactlyOnceWith(sessionPath, cwd);
		expect(store.getState()).toMatchObject({
			activeHarness: harnessId,
			activePath: sessionPath,
			activeWorkspaceKey: cwd,
			previewPath: null,
			items: [{ text: "question" }],
		});
		expect(bridge.notify).toHaveBeenCalledTimes(1);
	});
});
