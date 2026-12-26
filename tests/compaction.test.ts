/**
 * Compaction refusals.
 *
 * pi answers a manual `compact` on a short session with a plain sentence
 * ("Nothing to compact (session too small)") and the main process used to let that
 * rejection travel all the way to the renderer, so the toast read the raw
 * exception. The outcome type exists so
 * the renderer can say it in the user's language, and so one click produces one
 * notice instead of pi's event plus the request's rejection.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { classifyCompactionFailure } from "../src/shared/domain/compaction";
import type { AgentEvent, SessionState } from "../src/shared/protocol/types";

const session: SessionState = {
	sessionId: "s",
	sessionFile: "/a.jsonl",
	thinkingLevel: "off",
	isStreaming: false,
	isCompacting: false,
	autoCompactionEnabled: true,
	messageCount: 0,
	pendingMessageCount: 0,
};

const bridge = {
	abort: vi.fn(),
	prompt: vi.fn(),
	steer: vi.fn(),
	compact: vi.fn(),
	getState: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.getState.mockResolvedValue(session);
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(null);
	(globalThis as unknown as { window: unknown }).window = { pi: bridge };
});

afterEach(() => {
	delete (globalThis as unknown as { window?: unknown }).window;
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
		session,
		items: [],
		sessions: [],
		notices: [],
	});
	return store;
}

const compactEnd = (extra: Partial<AgentEvent>): AgentEvent =>
	({ type: "compaction_end", sessionKey: "k-a", sessionPath: "/a.jsonl", ...extra }) as AgentEvent;

describe("compaction outcomes", () => {
	it.each(["codex", "pi"] as const)(
		"holds %s input until manual compaction finishes and reports the outcome once",
		async (activeHarness) => {
			const store = await freshStore();
			store.setState({ activeHarness });
			let complete!: () => void;
			bridge.compact.mockImplementation(
				() =>
					new Promise((resolve) => {
						complete = () => resolve({ ok: true });
					}),
			);
			const { compact, handleEvent, sendPrompt, steerRun } = store.getState();
			const request = compact();
			expect(store.getState().session?.isCompacting).toBe(true);
			await compact();
			expect(bridge.compact).toHaveBeenCalledOnce();
			handleEvent({ type: "compaction_start", reason: "manual", sessionKey: "k-a" });
			expect(await sendPrompt("draft")).toBe(false);
			expect(await steerRun("draft")).toBe(false);
			expect(bridge.prompt).not.toHaveBeenCalled();
			expect(bridge.steer).not.toHaveBeenCalled();
			expect(store.getState().items).toHaveLength(0);
			expect(store.getState().notices).toHaveLength(0);
			handleEvent(compactEnd({ reason: "manual", aborted: false }));
			complete();
			await request;
			expect(store.getState().session?.isCompacting).toBe(false);
			expect(store.getState().notices.map((n) => n.message)).toEqual(["Context compacted"]);
			expect(await sendPrompt("draft")).toBe(true);
			expect(bridge.prompt).toHaveBeenCalledOnce();
		},
	);

	it.each(["manual", "threshold", "overflow"] as const)("can stop %s compaction before agent_start", async (reason) => {
		const store = await freshStore();
		const { handleEvent, abort } = store.getState();
		handleEvent({ type: "compaction_start", reason, sessionKey: "k-a" });
		expect(store.getState().session).toMatchObject({ isStreaming: false, isCompacting: true });
		await abort();
		expect(bridge.abort).toHaveBeenCalledTimes(1);
		handleEvent(compactEnd({ reason, aborted: true }));
		expect(store.getState().session?.isCompacting).toBe(false);
		expect(bridge.getSessionStats).not.toHaveBeenCalled();
	});

	it("keeps a pending prompt through preflight compaction and lets pi start it once", async () => {
		const store = await freshStore();
		let acknowledge!: () => void;
		bridge.prompt.mockImplementation(
			() =>
				new Promise((resolve) => {
					acknowledge = () => resolve({ disposition: "started" });
				}),
		);
		const { sendPrompt, handleEvent } = store.getState();
		const sent = sendPrompt("continue");
		handleEvent({ type: "compaction_start", reason: "threshold", sessionKey: "k-a" });
		expect(store.getState().items).toHaveLength(1);
		handleEvent(compactEnd({ reason: "threshold" }));
		acknowledge();
		await sent;
		handleEvent({ type: "agent_start", sessionKey: "k-a" });
		expect(bridge.prompt).toHaveBeenCalledTimes(1);
		expect(store.getState().session).toMatchObject({ isStreaming: true, isCompacting: false });
	});

	it("keeps the run started after a slow compaction-end refresh", async () => {
		const store = await freshStore();
		const { handleEvent } = store.getState();
		const refresh = vi.spyOn(store.getState(), "refreshState");
		handleEvent(compactEnd({ reason: "threshold" }));
		handleEvent({ type: "agent_start", sessionKey: "k-a" });
		expect(refresh).toHaveBeenCalledOnce();
		await refresh.mock.results[0]?.value;
		expect(store.getState().session?.isStreaming).toBe(true);
	});

	it("does not erase a new compaction or restore an old one from late state reads", async () => {
		const store = await freshStore();
		const { refreshState, handleEvent } = store.getState();
		const idle = refreshState();
		handleEvent({ type: "compaction_start", reason: "manual", sessionKey: "k-a" });
		await idle;
		expect(store.getState().session?.isCompacting).toBe(true);
		bridge.getState.mockResolvedValueOnce({ ...session, isCompacting: true });
		const busy = refreshState();
		handleEvent(compactEnd({ reason: "manual" }));
		await busy;
		expect(store.getState().session?.isCompacting).toBe(false);
	});

	it("only applies the most recent state request even if the first one resolves first", async () => {
		const store = await freshStore();
		bridge.getState.mockResolvedValueOnce({ ...session, isCompacting: true });
		const stale = store.getState().refreshState();
		const latest = store.getState().refreshState();
		await stale;
		expect(store.getState().session?.isCompacting).toBe(false);
		await latest;
		expect(store.getState().session?.isCompacting).toBe(false);
	});

	it("refreshes the full gauge after manual compaction without waiting for a new message", async () => {
		const store = await freshStore();
		bridge.getSessionStats.mockResolvedValue({ contextUsage: { tokens: null, percent: null } });
		store.getState().handleEvent(compactEnd({ reason: "manual" }));
		await Promise.resolve();
		expect(store.getState().stats?.contextUsage?.tokens).toBeNull();
	});

	it("says a short session is not worth compacting, without pi's sentence", async () => {
		const store = await freshStore();
		bridge.compact.mockResolvedValue({ ok: false, problem: "too-small" });

		await store.getState().compact();

		const notices = store.getState().notices;
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatchObject({
			level: "info",
			message: "Nothing to compact yet: the session is still short",
			detail: undefined,
		});
	});

	it("keeps pi's text only as the detail of a real failure", async () => {
		const store = await freshStore();
		bridge.compact.mockResolvedValue({ ok: false, problem: "failed", detail: "API error: 401 unauthorized" });

		await store.getState().compact();

		expect(store.getState().notices).toEqual([
			expect.objectContaining({
				level: "error",
				message: "Compaction failed",
				detail: "Authentication failed — Check your API key or sign-in credentials in settings.",
			}),
		]);
	});

	it("keeps the success toast exactly once", async () => {
		const store = await freshStore();
		bridge.compact.mockResolvedValue({ ok: true });

		await store.getState().compact();

		expect(store.getState().notices).toEqual([
			expect.objectContaining({ level: "success", message: "Context compacted" }),
		]);
	});

	it("cleans a transport failure instead of echoing the Error label", async () => {
		const store = await freshStore();
		bridge.compact.mockRejectedValue(new Error("Error: pi is not running"));

		await store.getState().compact();

		expect(store.getState().notices).toEqual([
			expect.objectContaining({
				level: "error",
				message: "Compaction failed",
				detail: "The session process has stopped — Reopen this session or start a new one to continue.",
			}),
		]);
	});

	it("does not repeat a manual compaction that the click already reported", async () => {
		const store = await freshStore();
		bridge.compact.mockResolvedValue({ ok: false, problem: "too-small" });

		// pi emits its own event for the same attempt, either before or after the answer.
		store.getState().handleEvent(compactEnd({ reason: "manual", errorMessage: "Compaction failed: boom" }));
		await store.getState().compact();
		store.getState().handleEvent(compactEnd({ reason: "manual", errorMessage: "Compaction failed: boom" }));

		expect(store.getState().notices).toHaveLength(1);
	});

	it("still reports an automatic compaction that pi aborts or fails", async () => {
		const store = await freshStore();

		store.getState().handleEvent(compactEnd({ reason: "threshold", errorMessage: "Auto-compaction failed: boom" }));
		store.getState().handleEvent(compactEnd({ reason: "overflow", aborted: true }));

		const notices = store.getState().notices;
		expect(notices.map((notice) => [notice.level, notice.message])).toEqual([
			["error", "Compaction failed"],
			["warning", "Compaction aborted"],
		]);
		expect(notices[0]?.detail).toBe("Auto-compaction failed: boom");
	});

	it("still marks the session idle when pi refuses", async () => {
		const store = await freshStore();
		bridge.compact.mockResolvedValue({ ok: false, problem: "too-small" });
		const request = store.getState().compact();
		expect(store.getState().session?.isCompacting).toBe(true);
		await request;

		expect(store.getState().session?.isCompacting).toBe(false);
	});
});

/**
 * pi sends a sentence, not an error code, so the mapping is the only thing standing
 * between its wording and a translated notice. Both wordings pi ships for the short
 * session case must land on the same code.
 */
describe("classifyCompactionFailure", () => {
	it("maps the refusal sentences pi actually sends", () => {
		expect(classifyCompactionFailure("Nothing to compact (session too small)")).toEqual({
			ok: false,
			problem: "too-small",
		});
		expect(classifyCompactionFailure("n (session too small)")).toEqual({ ok: false, problem: "too-small" });
		expect(classifyCompactionFailure("Already compacted")).toEqual({ ok: false, problem: "already-compacted" });
		expect(classifyCompactionFailure("Compaction cancelled")).toEqual({ ok: false, problem: "cancelled" });
	});

	it("treats anything else as a failure and keeps the message", () => {
		expect(classifyCompactionFailure("API error: 401 unauthorized")).toEqual({
			ok: false,
			problem: "failed",
			detail: "API error: 401 unauthorized",
		});
	});
});
