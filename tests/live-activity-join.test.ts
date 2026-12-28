import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, AssistantMessage, PiStatusPayload, TranscriptMessage } from "../src/shared/protocol/types";
import { TranscriptList, TranscriptToolsContext } from "../src/renderer/src/features/chat/components/Transcript";
import type { PaneView } from "../src/renderer/src/features/split/model";
import { bridge, freshStore } from "./helpers/capabilities-store";
import { sessionState } from "./helpers/session";

function summary({ items, streaming, tools }: Pick<PaneView, "items" | "streaming" | "tools">) {
	const html = renderToStaticMarkup(
		createElement(
			TranscriptToolsContext.Provider,
			{ value: tools },
			createElement(TranscriptList, {
				items: items.filter((item) => item.kind === "assistant"),
				live: streaming ? { streaming, tools } : undefined,
				containerRef: { current: null },
			}),
		),
	);
	return [...html.matchAll(/class="tool-summary"[^>]*>([^<]+)<\/span>/g)].map((match) => match[1]);
}

function activity(path: string) {
	const pi = path.endsWith(".jsonl");
	const transcript: TranscriptMessage[] = [{ role: "user", content: "test", timestamp: 1 }];
	const events: AgentEvent[] = [];
	const content: AssistantMessage["content"] = [];
	for (const id of ["a", "b", "c"]) {
		const index = content.length;
		content.push({ type: "thinking", thinking: id }, { type: "toolCall", id, name: "bash", arguments: {} });
		if (pi) {
			transcript.push({
				role: "assistant",
				content: content.splice(0),
				timestamp: 2,
				stopReason: "toolUse",
			} as AssistantMessage);
		} else {
			events.push(
				{ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: index, delta: id } },
				{
					type: "message_update",
					assistantMessageEvent: { type: "toolcall_start", contentIndex: index + 1, toolName: "bash", id },
				},
			);
		}
		transcript.push({
			role: "toolResult",
			toolCallId: id,
			toolName: "bash",
			isError: false,
			content: [],
			timestamp: 3,
		});
	}
	const next: AgentEvent[] = [
		{
			type: "message_update",
			assistantMessageEvent: { type: "thinking_delta", contentIndex: content.length, delta: "d" },
		},
		{
			type: "message_update",
			assistantMessageEvent: { type: "toolcall_start", contentIndex: content.length + 1, id: "d", toolName: "bash" },
		},
		{ type: "tool_execution_end", toolName: "bash", toolCallId: "d" },
	];
	content.push({ type: "thinking", thinking: "d" }, { type: "toolCall", id: "d", name: "bash", arguments: {} });
	const final = { role: "assistant", content, timestamp: 4, stopReason: "stop" } as AssistantMessage;
	const history: TranscriptMessage[] = [
		...transcript,
		final,
		{ role: "toolResult", toolCallId: "d", toolName: "bash", isError: false, content: [], timestamp: 5 },
	];
	const open: PiStatusPayload = {
		status: "ready",
		sessionKey: "joined",
		sessionPath: path,
		state: sessionState(path, { isStreaming: true }),
		transcript,
		liveReplay: { through: 10, events },
	};
	return { open, next, final, history };
}

describe.each(["/b.jsonl", "acp://opencode/b", "acp://codex/b"])("joining another client's run on %s", (path) => {
	it.each(["sidebar", "split"])("keeps earlier activity in %s and counts the next step exactly once", async (mode) => {
		const store = await freshStore(false);
		const { open, next, final, history } = activity(path);
		bridge.getState.mockResolvedValue(open.state);
		let resolve!: (value: PiStatusPayload) => void;
		const pending = new Promise<PiStatusPayload>((done) => {
			resolve = done;
		});
		Object.assign(window.pi, {
			switchSession: vi.fn(() => pending),
			openBackground: vi.fn(() => pending),
			getMessagesPage: vi.fn(),
		});
		const pane = mode === "split";
		const view = () => (pane ? store.getState().extraPanes[0]!.view : store.getState());
		const opening = pane ? store.getState().addSplitPane(path) : store.getState().switchSession(path);
		const emit = (event: AgentEvent, eventSeq: number) =>
			store.getState().handleEvent({ ...event, sessionKey: "joined", sessionPath: path, eventSeq });
		emit(next[0]!, 11);
		resolve(open);
		await opening;
		emit(next[0]!, 10);
		expect(view().streaming?.thinking).toBe(path.endsWith(".jsonl") ? "d" : "abcd");
		emit(next[1]!, 12);
		emit(next[2]!, 13);
		const label = ["已思考 4 轮，执行命令 4 次"];
		expect(summary(view())).toEqual(label);
		emit({ type: "message_end", message: final }, 14);
		expect(summary(view())).toEqual(label);
		const reopened = await freshStore(false);
		await reopened
			.getState()
			.handleSessionOpen({ ...open, state: sessionState(path), transcript: history, liveReplay: undefined });
		expect(summary(reopened.getState())).toEqual(label);
	});
});
