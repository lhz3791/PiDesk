import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, AssistantMessage, PiStatusPayload } from "../src/shared/protocol/types";
import { bridge, freshStore } from "./helpers/capabilities-store";
import { sessionState } from "./helpers/session";

const question = { role: "user", content: "question", timestamp: 1 } as const;
const answer: AssistantMessage = {
	role: "assistant",
	content: [{ type: "text", text: "one two three" }],
	model: "test",
	api: "test",
	provider: "test",
	stopReason: "stop",
	timestamp: 2,
	usage: {
		input: 1,
		output: 1,
		totalTokens: 2,
		cacheRead: 0,
		cacheWrite: 0,
		cost: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 },
	},
};

function delta(eventSeq: number, delta: string): AgentEvent {
	return {
		sessionKey: "target",
		eventSeq,
		type: "message_update",
		assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta },
	};
}

const end: AgentEvent = { sessionKey: "target", eventSeq: 8, type: "message_end", message: answer };

describe.each(["/b.jsonl", "acp://opencode/b", "acp://codex/b"])("mobile join %s", (path) => {
	async function setup() {
		const store = await freshStore(false);
		const state = sessionState(path, { isStreaming: true });
		const open: PiStatusPayload = {
			status: "ready",
			sessionKey: "target",
			sessionPath: path,
			state,
			transcript: [question],
			transcriptOffset: 12,
			transcriptTotal: 13,
			liveReplay: {
				through: 5,
				events: [
					{
						type: "message_update",
						assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "thinking" },
					},
					delta(4, "one"),
					{ type: "tool_execution_start", toolCallId: "tool", toolName: "read", args: { path: "demo" } },
					{
						type: "tool_execution_update",
						toolCallId: "tool",
						toolName: "read",
						partialResult: { content: [{ type: "text", text: "progress" }] },
					},
				],
			},
		};
		bridge.getState.mockResolvedValue(state);
		let resolve!: (reply: PiStatusPayload) => void;
		const pending = new Promise<PiStatusPayload>((done) => {
			resolve = done;
		});
		Object.assign(window.pi, { switchSession: vi.fn(() => pending) });
		const opening = store.getState().switchSession(path);
		return { store, open, resolve, opening };
	}

	it("joins mid-answer, folds updates on either side of the open once, and settles once", async () => {
		const { store, open, resolve, opening } = await setup();
		const emit = store.getState().handleEvent;
		emit(delta(4, "one"));
		emit(delta(6, " two"));
		emit({ ...delta(7, "wrong"), sessionKey: "other" });
		resolve(open);
		await opening;
		expect(store.getState().items.map((item) => item.text)).toEqual(["question"]);
		expect(store.getState().transcriptOffset).toBe(12);
		expect(store.getState().streaming).toMatchObject({ text: "one two", thinking: "thinking" });
		expect(store.getState().tools.tool).toMatchObject({
			status: "running",
			output: "progress",
			args: { path: "demo" },
		});
		emit(delta(5, "late duplicate"));
		emit(delta(7, " three"));
		expect(store.getState().streaming?.text).toBe("one two three");
		emit(end);
		expect(store.getState().streaming).toBeNull();
		expect(store.getState().items.map((item) => item.text)).toEqual(["question", "one two three"]);
	});

	it("merges an answer that finished during the history read and reopens without a draft", async () => {
		const { store, open, resolve, opening } = await setup();
		store.getState().handleEvent(end);
		const transcript = [question, answer];
		resolve({ ...open, transcript });
		await opening;
		expect(store.getState().streaming).toBeNull();
		expect(store.getState().items.map((item) => item.text)).toEqual(["question", "one two three"]);
		const reopened = await freshStore(false);
		await reopened
			.getState()
			.handleSessionOpen({ ...open, transcript, state: sessionState(path), liveReplay: { through: 9, events: [] } });
		expect(reopened.getState().streaming).toBeNull();
		expect(reopened.getState().items.map((item) => item.text)).toEqual(["question", "one two three"]);
	});
});
