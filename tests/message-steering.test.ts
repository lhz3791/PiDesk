import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_ACP_CAPABILITIES } from "../src/shared/domain/harness";
import { useTranscriptTail } from "../src/renderer/src/features/chat/components/TranscriptTail";
import { emptyPaneView, foldPaneEvent } from "../src/renderer/src/features/split/model";
import { bridge, freshStore } from "./helpers/capabilities-store";

describe("following the transcript after sending", () => {
	it.each(["pi", "opencode", "codex"] as const)(
		"resumes once per local %s prompt or steer, including after a history jump",
		async (activeHarness) => {
			const store = await freshStore(false);
			store.setState({
				activeHarness,
				...(activeHarness === "pi"
					? {}
					: { activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, directSteering: true } }),
			});
			const { handleEvent, sendPrompt, focusTranscriptItem, resetTranscript } = store.getState();
			const focus = () => store.getState().transcriptFocus;
			handleEvent({ type: "message_end", message: { role: "user", timestamp: 1, content: "previous" } });
			expect(focus()).toBeUndefined();
			focusTranscriptItem(store.getState().items[0]!.id);
			const jump = focus();
			expect(await sendPrompt("  ")).toBe(false);
			expect(focus()).toBe(jump);

			const prompt = sendPrompt("new");
			expect(focus()).toEqual({ bottom: true, nonce: 2 });
			expect(await prompt).toBe(true);
			const sent = focus();
			handleEvent({ type: "message_end", message: { role: "user", timestamp: 2, content: "new" } });
			expect(focus()).toBe(sent);

			store.setState({ session: { ...store.getState().session!, isStreaming: true } });
			expect(await sendPrompt("redirect")).toBe(true);
			expect(focus()).toEqual({ bottom: true, nonce: 3 });
			resetTranscript();
			expect(focus()).toBeUndefined();
		},
	);
});

describe("sending while a run streams", () => {
	it.each(["codex", "opencode"] as const)(
		"places a %s steer at the echoed user message boundary and leaves the turn active",
		async (activeHarness) => {
			const store = await freshStore(true);
			store.setState({
				activeHarness,
				activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, directSteering: true },
			});
			const image = { type: "image" as const, data: "YQ==", mimeType: "image/png" };
			bridge.steer.mockResolvedValue("steered");
			expect(await store.getState().sendPrompt("  inspect this  ", [image])).toBe(true);
			expect(bridge.steer).toHaveBeenCalledWith("inspect this", [image]);
			expect(store.getState().notices).toHaveLength(0);
			expect(bridge.prompt).not.toHaveBeenCalled();
			expect(bridge.followUp).not.toHaveBeenCalled();
			expect(store.getState().items).toMatchObject([
				{ kind: "user", text: "inspect this", images: [image], streaming: true },
			]);
			store.getState().handleEvent({
				type: "message_end",
				message: { role: "user", content: [{ type: "text", text: "inspect this" }, image], timestamp: 10 },
			});
			expect(store.getState().items).toMatchObject([
				{ kind: "user", text: "inspect this", images: [image], streaming: false },
			]);
			expect(store.getState().session?.isStreaming).toBe(true);
			expect(store.getState().queue.steering).toEqual([]);
		},
	);

	it.each(["codex", "opencode"] as const)(
		"returns a rejected %s steer to the composer without starting another turn",
		async (activeHarness) => {
			const store = await freshStore(true);
			store.setState({
				activeHarness,
				activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, directSteering: true },
			});
			bridge.steer.mockRejectedValue(new Error("No active turn"));
			expect(await store.getState().sendPrompt("try again")).toBe(false);
			expect(store.getState().items).toHaveLength(0);
			expect(store.getState().notices).toHaveLength(1);
			store.setState({ activeHarness: "opencode", activeCapabilities: DEFAULT_ACP_CAPABILITIES });
			expect(await store.getState().sendPrompt("wait")).toBe(false);
			expect(bridge.steer).toHaveBeenCalledTimes(1);
			expect(bridge.prompt).not.toHaveBeenCalled();
		},
	);

	it("shows an accepted OpenCode steer from another view before its echo", async () => {
		const store = await freshStore(true);
		const { handleEvent } = store.getState();
		handleEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "working" },
		});
		handleEvent({
			type: "message_start",
			steer: true,
			message: { role: "user", content: "redirect", timestamp: 5 },
		} as never);
		expect(store.getState().items).toMatchObject([{ kind: "user", text: "redirect", streaming: true }]);
		handleEvent({
			type: "message_start",
			steer: true,
			message: { role: "user", content: "second", timestamp: 6 },
		} as never);
		expect(store.getState().items.map((item) => [item.text, item.streaming])).toEqual([
			["redirect", true],
			["second", true],
		]);
		handleEvent({ type: "message_end", message: { role: "user", content: "redirect", timestamp: 5 } } as never);
		expect(store.getState().items.map((item) => [item.text, item.streaming])).toEqual([
			["redirect", false],
			["second", true],
		]);
	});

	it("keeps the sender's optimistic row when the ACP steer start arrives", async () => {
		const store = await freshStore(true);
		store.setState({
			activeHarness: "opencode",
			activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, directSteering: true },
		});
		bridge.steer.mockResolvedValue("steered");
		await store.getState().sendPrompt("redirect");
		const id = store.getState().items[0]!.id;
		store.getState().handleEvent({
			type: "message_start",
			steer: true,
			message: { role: "user", content: "redirect", timestamp: 10 },
		} as never);
		expect(store.getState().items).toMatchObject([{ id, kind: "user", text: "redirect", streaming: true }]);
		store
			.getState()
			.handleEvent({ type: "message_end", message: { role: "user", content: "redirect", timestamp: 10 } } as never);
		expect(store.getState().items).toMatchObject([{ id, kind: "user", text: "redirect", streaming: false }]);
	});

	it("steers directly into the active run instead of queueing a follow-up", async () => {
		const streaming = await freshStore(true);
		await streaming.getState().sendPrompt("then run the tests");
		expect(bridge.steer).toHaveBeenCalledWith("then run the tests", undefined);
		expect(bridge.followUp).not.toHaveBeenCalled();
		// A steering send echoes optimistically while joining the active turn.
		expect(streaming.getState().items).toHaveLength(1);

		const idle = await freshStore(false);
		await idle.getState().sendPrompt("start here");
		expect(bridge.prompt).toHaveBeenCalledWith({ message: "start here", images: undefined });
		expect(bridge.steer).toHaveBeenCalledTimes(1);
	});

	it("keeps attachments from a steering send when pi names the message in queue_update", async () => {
		const store = await freshStore(true);
		const image = { type: "image" as const, data: "cGl4ZWxz", mimeType: "image/png" };
		bridge.steer.mockResolvedValue("queued");
		await store.getState().sendPrompt("inspect this", [image]);

		store.getState().handleEvent({
			type: "queue_update",
			steering: ["inspect this"],
			followUp: [],
		} as never);

		expect(store.getState().queueImages.steering).toEqual([[image]]);
	});

	it("steer joins the running conversation, echoed optimistically", async () => {
		const streaming = await freshStore(true);
		await streaming.getState().steerRun("stop, wrong file");
		expect(bridge.steer).toHaveBeenCalledWith("stop, wrong file", undefined);
		expect(streaming.getState().items).toHaveLength(1);
	});
});

describe("live steering feedback", () => {
	it.each(["pi", "codex", "opencode"] as const)(
		"keeps repeated %s sends below the current answer and reconciles each once",
		async (activeHarness) => {
			const store = await freshStore(true);
			if (activeHarness !== "pi")
				store.setState({ activeHarness, activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, directSteering: true } });
			bridge.steer.mockResolvedValue(activeHarness === "pi" ? "queued" : "steered");
			const { handleEvent, sendPrompt } = store.getState();
			handleEvent({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "before" },
			});
			await sendPrompt("redirect");
			await sendPrompt("redirect");
			const ids = store.getState().items.map((item) => item.id);
			function Tail() {
				const { history, tail } = useTranscriptTail(store.getState().items, true);
				return createElement("div", null, history.length, " before ", tail);
			}
			const html = renderToStaticMarkup(createElement(Tail));
			expect(html).toContain("0 before ");
			expect(html.match(/redirect/g)).toHaveLength(2);
			handleEvent({
				type: "message_end",
				message: {
					role: "assistant",
					api: "test",
					model: "test",
					provider: "test",
					timestamp: 1,
					content: [{ type: "text", text: "before tail" }],
					stopReason: "stop",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
				},
			});
			for (const timestamp of [2, 3])
				handleEvent({ type: "message_end", message: { role: "user", timestamp, content: "redirect" } });
			const items = store.getState().items;
			expect(items.map((item) => item.text)).toEqual(["before tail", "redirect", "redirect"]);
			expect(items.slice(1).map((item) => item.id)).toEqual(ids);
			expect(items.some((item) => item.streaming)).toBe(false);
			expect(bridge.steer).toHaveBeenCalledTimes(2);
			expect(bridge.prompt).not.toHaveBeenCalled();
		},
	);

	it("rolls back a rejected send in the original split pane after focus moves", async () => {
		const store = await freshStore(true);
		store.setState({
			activeHarness: "opencode",
			activeCapabilities: { ...DEFAULT_ACP_CAPABILITIES, directSteering: true },
		});
		bridge.steer.mockRejectedValue(new Error("no active turn"));
		const result = store.getState().sendPrompt("redirect");
		const items = store.getState().items;
		expect(items).toHaveLength(1);
		store.setState({
			activeSessionKey: "k-b",
			items: [],
			extraPanes: [
				{
					path: "/a.jsonl",
					sessionKey: "k-a",
					openId: Symbol(),
					cwd: "/",
					workspaceKey: "w",
					status: "ready",
					view: { ...emptyPaneView(), items },
				},
			],
		});
		expect(await result).toBe(false);
		expect(store.getState().extraPanes[0]?.view.items).toEqual([]);
	});

	it.each(["pi", "opencode", "codex"] as const)(
		"flushes a lingering %s streaming draft above the next user message on agent_start and agent_settled",
		async (activeHarness) => {
			const store = await freshStore(false);
			store.setState({ activeHarness });
			const { handleEvent, sendPrompt } = store.getState();

			// Lingering draft from an un-settled turn while isStreaming was lost.
			handleEvent({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "previous reply" },
			});
			expect(store.getState().streaming?.text).toBe("previous reply");

			// Sending while agent_start arrives flushes the old draft above the new user message.
			bridge.prompt.mockResolvedValue({ disposition: "started" });
			await sendPrompt("follow up");
			handleEvent({ type: "agent_start" });
			expect(store.getState().streaming).toBeNull();
			handleEvent({ type: "message_end", message: { role: "user", content: "follow up", timestamp: 20 } });
			handleEvent({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "new reply" },
			});
			expect(store.getState().items.map((item) => [item.kind, item.text, item.streaming ?? false])).toEqual([
				["assistant", "previous reply", false],
				["user", "follow up", false],
			]);
			expect(store.getState().streaming?.text).toBe("new reply");

			// agent_settled with a pending optimistic user row keeps the flushed draft above that row.
			await sendPrompt("second");
			handleEvent({ type: "agent_settled", aborted: false });
			handleEvent({ type: "message_end", message: { role: "user", content: "second", timestamp: 30 } });
			expect(store.getState().items.map((item) => [item.kind, item.text, item.streaming ?? false])).toEqual([
				["assistant", "previous reply", false],
				["user", "follow up", false],
				["assistant", "new reply", false],
				["user", "second", false],
			]);

			// Split pane reducer keeps the same order.
			let pane = emptyPaneView({
				sessionId: "s",
				sessionFile: "/s",
				thinkingLevel: "off",
				isStreaming: false,
				isCompacting: false,
				autoCompactionEnabled: false,
				messageCount: 0,
				pendingMessageCount: 0,
			});
			pane = foldPaneEvent(pane, {
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "pane old" },
			});
			pane = foldPaneEvent(pane, { type: "agent_start" });
			pane = foldPaneEvent(pane, {
				type: "message_end",
				message: { role: "user", content: "pane user", timestamp: 40 },
			});
			expect(pane.streaming).toBeNull();
			expect(pane.items.map((item) => [item.kind, item.text])).toEqual([
				["assistant", "pane old"],
				["user", "pane user"],
			]);

			pane = foldPaneEvent(pane, {
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "pane new" },
			});
			pane = foldPaneEvent(pane, {
				type: "message_start",
				steer: true,
				message: { role: "user", content: "pane pending", timestamp: 50 },
			} as never);
			pane = foldPaneEvent(pane, { type: "agent_settled", aborted: false });
			pane = foldPaneEvent(pane, {
				type: "message_end",
				message: { role: "user", content: "pane pending", timestamp: 50 },
			});
			expect(pane.items.map((item) => [item.kind, item.text])).toEqual([
				["assistant", "pane old"],
				["user", "pane user"],
				["assistant", "pane new"],
				["user", "pane pending"],
			]);
		},
	);
});
