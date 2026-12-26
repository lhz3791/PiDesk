/**
 * Store actions behind the pi capability affordances.
 *
 * pi's queue RPCs are all-or-nothing (`clear_queue` drops everything) and `fork`
 * moves the live branch, so both store actions carry reassembly logic: the
 * queue must be rebuilt in its original order minus the removed message, and
 * the fork must reload the transcript and hand the prompt back to the composer.
 */
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ACP_CAPABILITIES } from "../src/shared/domain/harness";
import { sessionState } from "./helpers/session";

import { bridge, freshStore } from "./helpers/capabilities-store";

describe("removing one queued message", () => {
	it("clears the queue and puts the rest back in their original order", async () => {
		const store = await freshStore(true);
		store.setState({
			queue: {
				steering: ["steer one", "steer two"],
				followUp: ["follow one", "follow two"],
			},
		});

		await store.getState().removeQueuedMessage("steering", 0);
		expect(bridge.clearQueue).toHaveBeenCalledTimes(1);
		// Everything the user kept is re-sent in order, steering first.
		expect(bridge.steer.mock.calls.map((call) => call[0])).toEqual(["steer two"]);
		expect(bridge.followUp.mock.calls.map((call) => call[0])).toEqual(["follow one", "follow two"]);
		expect(store.getState().queue).toEqual({ steering: ["steer two"], followUp: ["follow one", "follow two"] });
	});

	it("puts back the images attached to the messages it keeps", async () => {
		const store = await freshStore(true);
		const image = { type: "image" as const, data: "cGl4ZWxz", mimeType: "image/png" };
		store.setState({
			queue: { steering: ["steer one", "steer two"], followUp: ["follow one"] },
			queueImages: { steering: [[image], undefined], followUp: [[image]] },
		});

		await store.getState().removeQueuedMessage("steering", 0);

		expect(bridge.steer).toHaveBeenCalledWith("steer two", undefined);
		expect(bridge.followUp).toHaveBeenCalledWith("follow one", [image]);
		expect(store.getState().queueImages).toEqual({ steering: [undefined], followUp: [[image]] });
	});

	it("does not re-queue once the run has settled", async () => {
		const store = await freshStore(false);
		store.setState({ queue: { steering: ["steer one"], followUp: ["follow one"] } });

		await store.getState().removeQueuedMessage("followUp", 0);
		expect(bridge.clearQueue).toHaveBeenCalledTimes(1);
		expect(bridge.steer).not.toHaveBeenCalled();
		expect(bridge.followUp).not.toHaveBeenCalled();
		expect(store.getState().queue).toEqual({ steering: ["steer one"], followUp: [] });
	});

	it("ignores an index the queue no longer has", async () => {
		const store = await freshStore(true);
		store.setState({ queue: { steering: [], followUp: ["follow one"] } });

		expect(await store.getState().removeQueuedMessage("followUp", 3)).toBe(false);
		// Nothing was cleared, so a stale badge cannot drop the whole queue.
		expect(bridge.clearQueue).not.toHaveBeenCalled();
	});
});

describe("editing one queued message", () => {
	const image = { type: "image" as const, data: "cGl4ZWxz", mimeType: "image/png" };

	it("takes it back out of the queue and into the composer with its images", async () => {
		const store = await freshStore(true);
		store.setState({
			queue: { steering: ["steer one"], followUp: ["follow one", "follow two"] },
			queueImages: { steering: [undefined], followUp: [[image], undefined] },
		});

		await store.getState().editQueuedMessage("followUp", 0);

		// The message leaves pi's queue, or it would be delivered while the user edits.
		expect(bridge.clearQueue).toHaveBeenCalledTimes(1);
		expect(bridge.followUp.mock.calls.map((call) => call[0])).toEqual(["follow two"]);
		expect(store.getState().queue.followUp).toEqual(["follow two"]);
		const window = (globalThis as unknown as { window: { dispatchEvent: ReturnType<typeof vi.fn> } }).window;
		const event = window.dispatchEvent.mock.calls.at(-1)?.[0] as { type: string; detail: unknown };
		expect(event.type).toBe("pi:set-editor-text");
		// The images ride along: an edited prompt must resend what it carried.
		expect(event.detail).toEqual({ text: "follow one", images: [image] });
	});

	it("keeps the message queued when pi refuses the clear", async () => {
		const store = await freshStore(true);
		bridge.clearQueue.mockRejectedValue(new Error("queue is locked"));
		store.setState({ queue: { steering: [], followUp: ["follow one"] } });

		await store.getState().editQueuedMessage("followUp", 0);

		// Handing the text back would now show it twice: queued and as a draft.
		expect(store.getState().queue.followUp).toEqual(["follow one"]);
		const window = (globalThis as unknown as { window: { dispatchEvent: ReturnType<typeof vi.fn> } }).window;
		expect(window.dispatchEvent).not.toHaveBeenCalled();
		expect(store.getState().notices.at(-1)?.message).toBe("queue is locked");
	});
});

describe("forking from the history tree", () => {
	it("forks by entry id and follows pi to the new session file", async () => {
		const store = await freshStore(false);
		bridge.fork.mockResolvedValue({ text: "run the tests", cancelled: false });

		await store.getState().forkFromEntry("e9");

		// The tree already knows the id, so nothing is matched by text.
		expect(bridge.getForkMessages).not.toHaveBeenCalled();
		expect(bridge.fork).toHaveBeenCalledWith("e9");
		// A fork writes a new session file; the view and the sidebar follow it.
		expect(bridge.getState).toHaveBeenCalled();
		const window = (globalThis as unknown as { window: { dispatchEvent: ReturnType<typeof vi.fn> } }).window;
		expect(window.dispatchEvent.mock.calls[0]?.[0]).toMatchObject({
			type: "pi:set-editor-text",
			detail: "run the tests",
		});
	});

	it("reports an extension that vetoed the fork instead of reloading", async () => {
		const store = await freshStore(false);
		bridge.fork.mockResolvedValue({ text: "", cancelled: true });

		await store.getState().forkFromEntry("e9");

		expect(store.getState().notices.at(-1)?.message).toBe("The fork was canceled by an extension");
	});
});

describe("forking from a user message", () => {
	it("opens the OpenCode fork at the clicked duplicate and restores the draft there", async () => {
		const store = await freshStore(false);
		const sessionPath = "acp://opencode/ses_fork";
		const images = [{ type: "image", data: "YQ==", mimeType: "image/png" }];
		const switchSession = vi.fn(async (path: string) => {
			expect(window.dispatchEvent).not.toHaveBeenCalled();
			store.setState({ activeSessionKey: "new", activePath: path });
		});
		store.setState({
			activeHarness: "opencode",
			activePath: "acp://opencode/ses_source",
			activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, fork: true },
			switchSession,
		});
		bridge.getForkMessages.mockResolvedValue([
			{ entryId: "msg_first", text: "again" },
			{ entryId: "msg_last", text: "again" },
		]);
		bridge.fork.mockResolvedValue({ sessionPath, text: "again", images, cancelled: false });

		await store.getState().forkFromMessage("again", 1);
		expect(bridge.fork).toHaveBeenCalledWith("msg_first");
		expect(switchSession).toHaveBeenCalledWith(sessionPath);
		expect(window.dispatchEvent).toHaveBeenCalledWith(
			expect.objectContaining({ type: "pi:set-editor-text", detail: { text: "again", images } }),
		);
	});

	it("keeps the Codex turn id on the echoed row when a steer repeats the same text", async () => {
		const store = await freshStore(false);
		store.setState({
			activeHarness: "codex",
			activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, fork: true, revert: "chat-only" },
		});
		const prompt = { role: "user" as const, content: "again", timestamp: 123 };
		store.getState().handleEvent({ type: "message_end", message: { ...prompt, entryId: "entry" } });
		store.getState().handleEvent({ type: "message_end", message: prompt });
		const [first, steer] = store.getState().items;
		expect(first?.entryId).toBe("entry");
		expect(steer?.entryId).toBeUndefined();
		await store.getState().forkFromMessage("again", 1, first?.entryId);
		expect(bridge.fork).toHaveBeenCalledWith("entry");
		expect(bridge.getForkMessages).not.toHaveBeenCalled();
	});

	it("edits a replayed OpenCode prompt by its native id without listing the whole chat", async () => {
		const store = await freshStore(false);
		store.setState({
			activeHarness: "opencode",
			activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, revert: "chat-only" },
		});
		bridge.revert.mockResolvedValue({ text: "again" });
		await store.getState().revertMessage("again", 1, "msg_old");
		expect(bridge.revert).toHaveBeenCalledWith("msg_old");
		expect(bridge.getForkMessages).not.toHaveBeenCalled();
		expect(window.dispatchEvent).toHaveBeenCalledWith(
			expect.objectContaining({ detail: { text: "again", images: [] } }),
		);
	});

	it("leaves unsupported harnesses running and ignores points from a previous session", async () => {
		const store = await freshStore(true);
		store.setState({ activeCapabilities: DEFAULT_ACP_CAPABILITIES });
		await store.getState().forkFromMessage("hello");
		await store.getState().revertMessage("hello");
		expect(bridge.abort).not.toHaveBeenCalled();
		expect(bridge.getForkMessages).not.toHaveBeenCalled();

		store.setState({ activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, revert: "chat-only" } });
		bridge.getForkMessages.mockImplementation(async () => {
			store.setState({ activeSessionKey: "another" });
			return [{ entryId: "msg_first", text: "hello" }];
		});
		await store.getState().revertMessage("hello");
		expect(bridge.revert).not.toHaveBeenCalled();
		expect(window.dispatchEvent).not.toHaveBeenCalled();
	});

	it("forks at the newest point carrying the text and hands the prompt to the composer", async () => {
		const store = await freshStore(false);
		bridge.getForkMessages.mockResolvedValue([
			{ entryId: "e1", text: "run the tests" },
			{ entryId: "e2", text: "run the tests" },
		]);
		bridge.fork.mockResolvedValue({ text: "run the tests", cancelled: false });

		await store.getState().forkFromMessage("run the tests");
		expect(bridge.fork).toHaveBeenCalledWith("e2");
		expect(store.getState().items).toEqual([]);
		const window = (globalThis as unknown as { window: { dispatchEvent: ReturnType<typeof vi.fn> } }).window;
		const event = window.dispatchEvent.mock.calls[0]?.[0] as { type: string; detail: unknown };
		expect(event.type).toBe("pi:set-editor-text");
		expect(event.detail).toBe("run the tests");
	});

	it("bails with a notice when no fork point carries the text", async () => {
		const store = await freshStore(false);
		bridge.getForkMessages.mockResolvedValue([{ entryId: "e1", text: "other" }]);

		await store.getState().forkFromMessage("run the tests");
		expect(bridge.fork).not.toHaveBeenCalled();
		expect(store.getState().notices).toHaveLength(1);
	});

	it("aborts an active run before forking from a user message", async () => {
		const store = await freshStore(true);
		const order: string[] = [];
		bridge.clearQueue.mockImplementation(async () => {
			order.push("clearQueue");
		});
		bridge.abort.mockImplementation(async () => {
			order.push("abort");
		});
		bridge.getForkMessages.mockImplementation(async () => {
			order.push("getForkMessages");
			return [{ entryId: "e2", text: "run the tests" }];
		});
		bridge.fork.mockImplementation(async () => {
			order.push("fork");
			return { text: "run the tests", cancelled: false };
		});
		store.setState({
			queue: { steering: ["extra"], followUp: [] },
			streaming: { itemId: "s1", text: "partial", thinking: "", toolCalls: {}, timestamp: 1 },
		});

		await store.getState().forkFromMessage("run the tests");

		expect(order).toEqual(["clearQueue", "abort", "getForkMessages", "fork"]);
		expect(store.getState().streaming).toBeNull();
		expect(store.getState().queue).toEqual({ steering: [], followUp: [] });
	});
});

describe("taking a prompt back", () => {
	const image = { type: "image" as const, data: "cGl4ZWxz", mimeType: "image/png" };

	it("removes the message, reloads, and hands the prompt back with its images", async () => {
		const store = await freshStore(false);
		bridge.getForkMessages.mockResolvedValue([
			{ entryId: "e1", text: "run the tests" },
			{ entryId: "e2", text: "run the tests" },
		]);
		bridge.revert.mockResolvedValue({ text: "run the tests", images: [image] });
		store.setState({ cwd: "/work/demo" });

		await store.getState().revertMessage("run the tests", 1);

		// fromEnd 1 is the older of the two identical prompts.
		expect(bridge.revert).toHaveBeenCalledWith("e1");
		// The branch lost the message and its reply, so the view and sidebar reload.
		expect(bridge.getMessages).toHaveBeenCalled();
		expect(bridge.getState).toHaveBeenCalled();
		expect(bridge.listSessions).toHaveBeenCalledWith("/work/demo");
		const window = (globalThis as unknown as { window: { dispatchEvent: ReturnType<typeof vi.fn> } }).window;
		expect(window.dispatchEvent.mock.calls.at(-1)?.[0]).toMatchObject({
			type: "pi:set-editor-text",
			detail: { text: "run the tests", images: [image] },
		});
	});

	it("bails with a notice when the transcript no longer matches the branch", async () => {
		const store = await freshStore(false);
		bridge.getForkMessages.mockResolvedValue([{ entryId: "e1", text: "other" }]);

		await store.getState().revertMessage("run the tests");

		expect(bridge.revert).not.toHaveBeenCalled();
		expect(store.getState().notices).toHaveLength(1);
	});

	it("reports a cut pi could not reload instead of emptying the composer", async () => {
		const store = await freshStore(false);
		bridge.getForkMessages.mockResolvedValue([{ entryId: "e1", text: "run the tests" }]);
		bridge.revert.mockRejectedValue(new Error("pi did not switch to that session"));

		await store.getState().revertMessage("run the tests");

		// The user reads why it failed in the notice's detail line.
		expect(store.getState().notices.at(-1)?.detail).toContain("pi did not switch to that session");
		const window = (globalThis as unknown as { window: { dispatchEvent: ReturnType<typeof vi.fn> } }).window;
		expect(window.dispatchEvent).not.toHaveBeenCalled();
	});

	it("aborts an active run before reverting a message back to the composer", async () => {
		const store = await freshStore(true);
		const order: string[] = [];
		bridge.abort.mockImplementation(async () => {
			order.push("abort");
		});
		bridge.getForkMessages.mockImplementation(async () => {
			order.push("getForkMessages");
			return [{ entryId: "e1", text: "run the tests" }];
		});
		bridge.revert.mockImplementation(async () => {
			order.push("revert");
			return { text: "run the tests", images: [image] };
		});
		store.setState({
			streaming: { itemId: "s1", text: "partial", thinking: "", toolCalls: {}, timestamp: 1 },
		});

		await store.getState().revertMessage("run the tests", 0);

		expect(order).toEqual(["abort", "getForkMessages", "revert"]);
		expect(store.getState().streaming).toBeNull();
		const window = (globalThis as unknown as { window: { dispatchEvent: ReturnType<typeof vi.fn> } }).window;
		expect(window.dispatchEvent.mock.calls.at(-1)?.[0]).toMatchObject({
			type: "pi:set-editor-text",
			detail: { text: "run the tests", images: [image] },
		});
	});
});

describe("multi-harness runtime and config guards", () => {
	it("allows opening a Codex session when only pi CLI is missing", async () => {
		const store = await freshStore(false);
		store.setState({ runtimeMissing: true, cwd: "/work" });
		bridge.newSession.mockResolvedValue({
			status: "ready",
			sessionKey: "k-cx",
			sessionPath: "acp://codex/t1",
			harnessId: "codex",
			state: sessionState("acp://codex/t1"),
		});

		await store.getState().newSession({ cwd: "/work", harnessId: "codex" });
		expect(bridge.newSession).toHaveBeenCalledWith("/work", "codex");
		expect(store.getState().activeHarness).toBe("codex");
	});

	it("ignores stale setConfigOption replies after switching sessions", async () => {
		const store = await freshStore(false);
		let resolveOld!: (value: unknown) => void;
		bridge.setConfigOption.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveOld = resolve;
				}),
		);

		const pending = store.getState().setConfigOption("effort", "high");
		store.setState({ activeSessionKey: "k-b", configOptions: [] });
		resolveOld([{ id: "effort", name: "Effort", currentValue: "high", options: [] }]);
		await pending;

		expect(store.getState().configOptions).toEqual([]);
	});
});
