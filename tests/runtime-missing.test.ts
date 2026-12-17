/**
 * First-run onboarding and offline degradation when no local pi CLI is found.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { isPiMissingError, PI_CLI_MISSING_MESSAGE } from "../src/shared/domain/runtime";

const savedSession = {
	path: "/w-a/s1.jsonl",
	id: "s1",
	cwd: "/w-a",
	name: "Saved chat",
	created: "2026-01-01T00:00:00Z",
	modified: "2026-01-02T00:00:00Z",
	messageCount: 2,
	firstMessage: "hello",
};

const savedMessages = [
	{ role: "user", content: [{ type: "text", text: "hello" }], timestamp: 1 },
	{
		role: "assistant",
		content: [{ type: "text", text: "hi there" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude",
		usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } },
		stopReason: "stop",
		timestamp: 2,
	},
];

function createBridge() {
	return {
		onEvent: vi.fn(() => () => {}),
		onStatus: vi.fn(() => () => {}),
		onExtensionUi: vi.fn(() => () => {}),
		onStderr: vi.fn(() => () => {}),
		onSessionOpen: vi.fn(() => () => {}),
		onSessionsChanged: vi.fn(() => () => {}),
		onUiSettings: vi.fn(() => () => {}),
		onBootstrapChanged: vi.fn(() => () => {}),
		getBootstrap: vi.fn(async () => ({
			cwd: "/w-a",
			runtimeMissing: true,
			workspaces: [
				{ key: "/w-a", cwd: "/w-a", label: "w-a" },
				{ key: "/w-b", cwd: "/w-b", label: "w-b" },
			],
			activeWorkspace: "/w-a",
			sessions: [savedSession],
			archivedSessions: [],
			platform: "linux",
		})),
		getProjectTrust: vi.fn(async () => ({ cwd: "/w-a", saved: null, needsDecision: false, sessionOnly: false })),
		start: vi.fn(),
		listSessions: vi.fn(async (cwd: string) => (cwd === "/w-a" ? [savedSession] : [])),
		listArchivedSessions: vi.fn(async () => []),
		getLiveSessions: vi.fn(async () => []),
		readSessionMessages: vi.fn(async () => savedMessages),
		closeWorkspace: vi.fn(async () => [{ key: "/w-b", cwd: "/w-b", label: "w-b" }]),
		gitStatus: vi.fn(async () => null),
		gitLog: vi.fn(async () => []),
		getAvailableModels: vi.fn(async () => []),
		getAvailableThinkingLevels: vi.fn(async () => ["off"]),
		getSessionStats: vi.fn(async () => null),
		getMessages: vi.fn(async () => []),
		retainSessions: vi.fn(async () => undefined),
	};
}

let bridge: ReturnType<typeof createBridge>;

beforeEach(() => {
	bridge = createBridge();
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

async function freshStore() {
	vi.resetModules();
	const [{ usePiStore }, { useUiStore }] = await Promise.all([
		import("../src/renderer/src/app/store"),
		import("../src/renderer/src/app/settings-store"),
	]);
	useUiStore.setState({ locale: "zh" });
	return usePiStore;
}

describe("missing pi CLI onboarding and offline degradation", () => {
	it("recognizes missing pi CLI errors", () => {
		expect(isPiMissingError(PI_CLI_MISSING_MESSAGE)).toBe(true);
		expect(isPiMissingError("network timeout")).toBe(false);
		expect(isPiMissingError(undefined)).toBe(false);
	});

	it("skips doomed startup spawns and enters guided setup when bootstrap reports runtimeMissing", async () => {
		const store = await freshStore();
		await store.getState().initialize();

		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState().runtimeMissing).toBe(true);
		expect(store.getState().status).toBe("error");
		expect(store.getState().statusMessage).toBeUndefined();
		expect(store.getState().notices).toEqual([]);
	});

	it("supports re-checking runtime and recovers cleanly once pi is installed", async () => {
		const store = await freshStore();
		await store.getState().initialize();

		bridge.start.mockRejectedValueOnce(new Error(PI_CLI_MISSING_MESSAGE));
		expect(await store.getState().retryRuntime()).toBe(false);
		expect(store.getState().runtimeMissing).toBe(true);
		expect(store.getState().runtimeCheckFailed).toBe(true);
		expect(store.getState().notices).toEqual([]);

		bridge.start.mockResolvedValueOnce({
			status: "ready",
			cwd: "/w-a",
			sessionKey: "k1",
			sessionPath: "/w-a/fresh.jsonl",
			state: {
				thinkingLevel: "off",
				isStreaming: false,
				isCompacting: false,
				sessionId: "fresh",
				sessionFile: "/w-a/fresh.jsonl",
				autoCompactionEnabled: true,
				messageCount: 0,
				pendingMessageCount: 0,
			},
		});
		expect(await store.getState().retryRuntime()).toBe(true);
		expect(store.getState().runtimeMissing).toBe(false);
		expect(store.getState().runtimeCheckFailed).toBe(false);
		expect(store.getState().status).toBe("ready");
		expect(store.getState().notices.at(-1)?.level).toBe("success");
	});

	it("switches and closes workspaces and previews saved sessions offline without pi", async () => {
		const store = await freshStore();
		await store.getState().initialize();

		// Opening a live saved session falls back to a read-only preview instead of failing.
		await store.getState().openWorkspaceSession("/w-a", savedSession.path);
		expect(store.getState().sessionPreview?.readOnly).toBe(true);
		expect(store.getState().sessionPreview?.items).toHaveLength(2);

		// New session brings the user back to the setup guide cleanly.
		await store.getState().newSession();
		expect(store.getState().sessionPreview).toBeNull();
		expect(store.getState().notices).toEqual([]);

		// Switching and closing the active workspace work offline.
		await store.getState().closeWorkspace("/w-a");
		expect(store.getState().activeWorkspaceKey).toBe("/w-b");
		expect(store.getState().cwd).toBe("/w-b");
		expect(bridge.closeWorkspace).toHaveBeenCalledWith("/w-a");
	});

	it("avoids failed restart toasts when saving providers offline and deduplicates notices", async () => {
		const store = await freshStore();
		await store.getState().initialize();

		await store.getState().applyModelProviders();
		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState().notices).toHaveLength(1);
		expect(store.getState().notices[0]?.level).toBe("info");

		store.getState().pushNotice("error", "same error", "same detail");
		store.getState().pushNotice("error", "same error", "same detail");
		expect(store.getState().notices.filter((n) => n.message === "same error")).toHaveLength(1);
	});
});
