/**
 * First-run onboarding and offline degradation when no local pi CLI is found.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { isPiMissingError, PI_CLI_MISSING_MESSAGE } from "../src/shared/domain/runtime";

import { sessionState } from "./helpers/session";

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

describe("kernel discovery from the session switcher", () => {
	const ids = ["pi", "opencode", "codex", "grok"] as const;

	it.each(ids)(
		"detects a new %s CLI without disturbing the live session and supports reopening history",
		async (id) => {
			const active = id === "pi" ? "opencode" : "pi";
			const harnesses = ids.map((key) => ({ id: key, available: key !== id }));
			const bootstrap = await bridge.getBootstrap();
			bridge.getBootstrap.mockResolvedValueOnce({ ...bootstrap, ...{ harnesses, defaultHarness: active } });
			const ready = { status: "ready", cwd: "/w-a", harnessId: id };
			const path = id === "pi" ? savedSession.path : `acp://${id}/saved`;
			const installed = { id, available: true, version: "2.0.0" };
			const listHarnesses = vi.fn(async () => [installed]);
			const newSession = vi.fn(async () => ({ ...ready, sessionKey: "fresh" }));
			const switchSession = vi.fn(async () => ({ ...ready, sessionKey: "saved", sessionPath: path }));
			Object.assign(bridge, { listHarnesses, newSession, switchSession });
			bridge.start.mockResolvedValueOnce({ ...ready, harnessId: active, sessionKey: "live" });
			const store = await freshStore();
			await store.getState().initialize();

			const actions = store.getState();
			await Promise.all([actions.refreshMissingHarnesses(), actions.refreshMissingHarnesses()]);
			await actions.refreshMissingHarnesses();
			expect(listHarnesses).toHaveBeenCalledOnce();
			expect(store.getState()).toMatchObject({ activeSessionKey: "live", activeHarness: active, status: "ready" });
			expect(store.getState().harnesses).toContainEqual(installed);
			expect(store.getState().bootstrap?.harnesses).toEqual(store.getState().harnesses);
			expect(bridge.start).toHaveBeenCalledOnce();
			expect(newSession).not.toHaveBeenCalled();
			await actions.newSession({ harnessId: id });
			expect(newSession).toHaveBeenCalledWith("/w-a", ...(id === "pi" ? [] : [id]));
			expect(store.getState()).toMatchObject({ activeSessionKey: "fresh", activeHarness: id });
			await actions.openWorkspaceSession("/w-a", path);
			expect(switchSession).toHaveBeenCalledWith(path, "/w-a");
			expect(store.getState()).toMatchObject({ activeSessionKey: "saved", activeHarness: id, activePath: path });
		},
	);

	it("allows explicitly selecting the previously missing default without auto-starting it", async () => {
		const store = await freshStore();
		const bootstrap = await bridge.getBootstrap();
		const harnesses = [{ id: "codex", available: false }];
		bridge.getBootstrap.mockResolvedValueOnce({ ...bootstrap, ...{ harnesses, defaultHarness: "codex" } });
		await store.getState().initialize();
		const newSession = vi.fn(async () => ({ status: "ready", sessionKey: "live", harnessId: "codex" }));
		Object.assign(bridge, { newSession });
		const actions = store.getState();
		await actions.refreshMissingHarnesses();
		expect(bridge.start).not.toHaveBeenCalled();
		const listHarnesses = vi
			.fn()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue([{ id: "codex", available: true }]);
		Object.assign(bridge, { listHarnesses });
		await actions.refreshMissingHarnesses();
		expect(store.getState()).toMatchObject({ harnesses, refreshingHarnesses: false, notices: [] });
		await actions.refreshMissingHarnesses();
		await actions.newSession();
		expect(newSession).not.toHaveBeenCalled();
		await actions.newSession({ harnessId: "codex" });
		expect(newSession).toHaveBeenCalledWith("/w-a", "codex");
		expect(store.getState().runtimeMissing).toBe(false);
	});
});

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

	it("keeps Pi history readable with an incompatible Node even when the CLI is installed", async () => {
		const bootstrap = await bridge.getBootstrap();
		bridge.getBootstrap.mockResolvedValueOnce({
			...bootstrap,
			...{ runtimeMissing: false, harnesses: [{ id: "pi", available: false, missingReason: "node-too-old" }] },
		});
		const store = await freshStore();
		await store.getState().initialize();
		await store.getState().openWorkspaceSession("/w-a", savedSession.path);
		expect(store.getState().sessionPreview?.readOnly).toBe(true);
		expect(store.getState().sessionPreview?.items).toHaveLength(2);
		expect(bridge.start).not.toHaveBeenCalled();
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

	it.each(["pi", "opencode", "codex", "grok"] as const)("installs %s once and waits for explicit setup", async (id) => {
		const store = await freshStore();
		await store.getState().initialize();
		const harness = { id, available: true, version: "1.2.3" };
		const addKernel = vi
			.fn()
			.mockResolvedValueOnce({ status: "failed", reason: "network" })
			.mockResolvedValueOnce({ status: "added", harness, kernel: { id, current: "1.2.3" } });
		Object.assign(bridge, { addKernel, setUiSettings: vi.fn(async () => ({ defaultHarness: id })) });
		const actions = store.getState();
		await actions.addKernel(id);
		expect(store.getState().kernelAddError).toEqual({ id, reason: "network" });
		const adding = actions.addKernel(id);
		expect(store.getState().addingKernel).toBe(id);
		await actions.addKernel("codex");
		await adding;
		expect(addKernel).toHaveBeenCalledTimes(2);
		expect(store.getState()).toMatchObject({
			runtimeMissing: true,
			harnesses: [harness],
			kernelAddError: undefined,
			addingKernel: undefined,
		});
		expect(bridge.start).not.toHaveBeenCalled();
		bridge.start.mockResolvedValueOnce({ status: "ready", cwd: "/w-a", sessionKey: "added", harnessId: id });
		expect(await actions.startKernel(id)).toBe(true);
		expect(bridge.start).toHaveBeenCalledWith(expect.objectContaining({ harnessId: id, cwd: "/w-a" }));
		expect(store.getState().runtimeMissing).toBe(false);
	});
	it("keeps setup available on start failure even for a missing non-Pi default", async () => {
		const bootstrap = await bridge.getBootstrap();
		bridge.getBootstrap.mockResolvedValueOnce({
			...bootstrap,
			...{ runtimeMissing: false, defaultHarness: "codex", harnesses: [{ id: "codex", available: false }] },
		});
		const store = await freshStore();
		await store.getState().initialize();
		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState().runtimeMissing).toBe(true);
		bridge.start.mockRejectedValueOnce(new Error("Codex boot failed"));
		expect(await store.getState().startKernel("codex")).toBe(false);
		expect(store.getState().runtimeMissing).toBe(true);
	});
	it("refreshes non-Pi availability without starting a missing Pi", async () => {
		const store = await freshStore();
		await store.getState().initialize();
		Object.assign(bridge, { listHarnesses: vi.fn(async () => [{ id: "codex", available: true }]) });
		expect(await store.getState().retryRuntime()).toBe(true);
		expect(store.getState().harnesses[0]?.id).toBe("codex");
		expect(bridge.start).not.toHaveBeenCalled();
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

	it.each(["codex", "opencode", "grok"] as const)("keeps %s usable when only Pi is missing", async (id) => {
		const store = await freshStore();
		await store.getState().initialize();
		store.setState({ activeHarness: id, status: "ready", runtimeMissing: false, activeSessionKey: "other" });
		await store.getState().openWorkspaceSession("/w-a", savedSession.path);
		expect(store.getState().sessionPreview?.readOnly).toBe(true);
		expect(bridge.start).not.toHaveBeenCalled();
		expect(store.getState().activeHarness).toBe(id);
	});

	it.each(["codex", "opencode", "grok"] as const)("keeps %s offline operations out of Pi", async (id) => {
		const store = await freshStore();
		await store.getState().initialize();
		const path = "acp://" + id + "/saved";
		store.setState({ activeHarness: id, sessions: [{ ...savedSession, path }] });
		await store.getState().applyModelProviders();
		await store.getState().openWorkspaceSession("/w-a", path);
		await store.getState().addSplitPane(path);
		expect(bridge.start).not.toHaveBeenCalled();
		expect(bridge.readSessionMessages).not.toHaveBeenCalled();
		expect(store.getState().sessionPreview).toBeNull();
		expect(
			store
				.getState()
				.notices.map((n) => n.message)
				.join(" "),
		).not.toMatch(/\bpi\b/i);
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

describe("sign-in during session open", () => {
	const authError = { status: "error", harnessId: "grok", message: "Authentication required" };
	const ready = { status: "ready", cwd: "/w-a", sessionKey: "new", harnessId: "grok" };

	it.each(["grok", "codex"] as const)("keeps %s installed across repeated login requests and retries", async (id) => {
		const store = await freshStore();
		const harness = { id, available: true };
		const addKernel = vi.fn(async () => ({ status: "added", harness, kernel: { id } }));
		const setUiSettings = vi.fn(async () => ({ defaultHarness: id }));
		Object.assign(bridge, { addKernel, setUiSettings });
		await store.getState().initialize();
		const actions = store.getState();
		await actions.addKernel(id);
		bridge.start
			.mockResolvedValueOnce({ ...authError, harnessId: id })
			.mockRejectedValueOnce(new Error("Authentication required"))
			.mockResolvedValueOnce({ ...ready, harnessId: id });
		for (let attempt = 0; attempt < 2; attempt++) {
			expect(await actions.startKernel(id)).toBe(false);
			expect(store.getState()).toMatchObject({
				kernelAuth: { id, cwd: "/w-a" },
				runtimeMissing: true,
				opening: null,
				notices: [],
				harnesses: [harness],
				addingKernel: undefined,
			});
			expect(setUiSettings).not.toHaveBeenCalled();
		}
		expect(await actions.startKernel(id)).toBe(true);
		expect(store.getState()).toMatchObject({ runtimeMissing: false, kernelAuth: undefined, status: "ready" });
		expect(addKernel).toHaveBeenCalledOnce();
		expect(setUiSettings).toHaveBeenCalledOnce();
	});

	it("keeps signed-out Codex history on the same session and retries without sending the draft", async () => {
		const store = await freshStore();
		await store.getState().initialize();
		const path = "acp://codex/saved";
		const state = sessionState(path, { messageCount: 2, loginRequired: true });
		store.setState({
			activeSessionKey: "reader",
			activePath: path,
			status: "ready",
			runtimeMissing: false,
			session: state,
			activeHarness: "codex",
		});
		const prompt = vi.fn();
		const reply = { status: "ready", sessionKey: "reader", harnessId: "codex", state };
		const restartAgent = vi
			.fn()
			.mockResolvedValueOnce(reply)
			.mockResolvedValueOnce({ ...reply, state: sessionState(path, { messageCount: 2 }) });
		Object.assign(bridge, { restartAgent, prompt });
		const actions = store.getState();
		expect(await actions.sendPrompt("draft")).toBe(false);
		expect(store.getState().kernelAuth).toMatchObject({ sessionKey: "reader", id: "codex" });
		expect(store.getState().items).toBe(actions.items);
		expect(await actions.startKernel("codex")).toBe(false);
		expect(store.getState().kernelAuth?.sessionKey).toBe("reader");
		expect(await actions.startKernel("codex")).toBe(true);
		expect(store.getState()).toMatchObject({ activeSessionKey: "reader", activePath: path, kernelAuth: undefined });
		expect(restartAgent.mock.calls).toEqual([["reader"], ["reader"]]);
		expect(prompt).not.toHaveBeenCalled();
	});

	it("allows changing kernels when the installed default requires login", async () => {
		const store = await freshStore();
		const bootstrap = await bridge.getBootstrap();
		const harnesses = ["pi", "grok"].map((id) => ({ id, available: true }));
		bridge.getBootstrap.mockResolvedValueOnce({
			...bootstrap,
			...{ harnesses, defaultHarness: "grok", runtimeMissing: false },
		});
		bridge.start.mockResolvedValueOnce(authError).mockResolvedValueOnce({ ...ready, harnessId: "pi" });
		await store.getState().initialize();
		expect(store.getState()).toMatchObject({ runtimeMissing: true, kernelAuth: { id: "grok" }, notices: [] });
		store.getState().dismissKernelAuth();
		expect(store.getState().kernelAuth).toBeUndefined();
		expect(await store.getState().startKernel("pi")).toBe(true);
		expect(store.getState().activeHarness).toBe("pi");
	});

	it("keeps the original workspace ready if the user closes the sign-in dialog", async () => {
		const store = await freshStore();
		await store.getState().initialize();
		store.setState({
			runtimeMissing: false,
			status: "ready",
			activeHarness: "pi",
			activeSessionKey: "live",
			activePath: savedSession.path,
		});
		bridge.start.mockResolvedValueOnce(authError);
		const path = "acp://grok/saved";
		await store.getState().start({ cwd: "/w-b", sessionPath: path });
		expect(store.getState().kernelAuth).toEqual({ id: "grok", path, cwd: "/w-b" });
		store.getState().dismissKernelAuth();
		expect(store.getState()).toMatchObject({
			activeSessionKey: "live",
			cwd: "/w-a",
			activeHarness: "pi",
			status: "ready",
			opening: null,
			notices: [],
			kernelAuth: undefined,
		});
	});

	it.each(["new", "saved"])("preserves the live Pi session and retries the %s Grok target", async (kind) => {
		const store = await freshStore();
		await store.getState().initialize();
		store.setState({
			runtimeMissing: false,
			status: "ready",
			activeHarness: "pi",
			activeSessionKey: "live",
			activePath: savedSession.path,
		});
		const path = "acp://grok/saved";
		const setUiSettings = vi.fn();
		const newSession = vi.fn().mockResolvedValueOnce(authError).mockResolvedValueOnce(ready);
		const switchSession = vi
			.fn()
			.mockRejectedValueOnce(new Error(authError.message))
			.mockResolvedValueOnce({ ...ready, sessionPath: path });
		Object.assign(bridge, { newSession, switchSession, setUiSettings });
		const actions = store.getState();
		if (kind === "saved") await actions.switchSession(path, { cwd: "/w-b" });
		else await actions.newSession({ harnessId: "grok" });
		expect(store.getState()).toMatchObject({
			activeSessionKey: "live",
			activeHarness: "pi",
			activePath: savedSession.path,
			status: "ready",
			runtimeMissing: false,
			opening: null,
			notices: [],
			kernelAuth: { id: "grok" },
		});
		expect(await actions.startKernel("grok")).toBe(true);
		if (kind === "saved") expect(switchSession).toHaveBeenNthCalledWith(2, path, "/w-b");
		else expect(newSession).toHaveBeenNthCalledWith(2, "/w-a", "grok");
		expect(setUiSettings).not.toHaveBeenCalled();
		expect(store.getState()).toMatchObject({ activeSessionKey: "new", kernelAuth: undefined });
	});
});
