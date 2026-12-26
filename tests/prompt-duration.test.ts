import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent, AssistantMessage, ToolResultMessage } from "@shared/protocol/types";
import { TranscriptList, TranscriptToolsContext } from "../src/renderer/src/features/chat/components/Transcript";
import {
	itemsFromMessages,
	toolsFromMessages,
	transcriptPatch,
} from "../src/renderer/src/features/chat/lib/transcript";

type State = Parameters<typeof transcriptPatch>[0];

function render(state: State) {
	return renderToStaticMarkup(
		createElement(
			TranscriptToolsContext.Provider,
			{ value: state.tools },
			createElement(TranscriptList, {
				items: state.items,
				containerRef: { current: null },
				live: state.streaming ? { streaming: state.streaming, tools: state.tools } : undefined,
			}),
		),
	);
}

afterEach(() => {
	vi.useRealTimers();
});

describe.each(["pi", "opencode", "codex"])("%s timing in the transcript", (kernel) => {
	const pi = kernel === "pi";
	const toolName = kernel === "opencode" ? "shell" : "bash";
	const args = { command: "npm test" };
	const message: AssistantMessage = {
		role: "assistant",
		api: pi ? "openai-completions" : kernel === "opencode" ? "acp" : "codex-app-server",
		provider: kernel,
		model: "test",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 1000,
		...(pi ? { durationMs: 7000 } : {}),
		content: [
			{ type: "thinking", thinking: "plan" },
			{ type: "toolCall", id: "a", name: toolName, arguments: args },
		],
	};
	const result: ToolResultMessage = {
		role: "toolResult",
		toolCallId: "a",
		toolName,
		isError: false,
		timestamp: 11000,
		...(pi ? { durationMs: 3000 } : {}),
		content: [],
	};

	it("times only the current thought and shows the same counts after reloading", () => {
		vi.useFakeTimers();
		vi.setSystemTime(1000);
		const state: State = { items: [], tools: {}, streaming: null };
		const send = (event: AgentEvent) => Object.assign(state, transcriptPatch(state, event));
		send({ type: "message_start", message });
		vi.advanceTimersByTime(5000);
		if (pi) send({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
		send({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan" } });
		vi.advanceTimersByTime(2000);
		expect(render(state)).toContain("思考中，用时 2 秒");
		if (pi)
			send({
				type: "message_update",
				assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "plan" },
			});
		send({
			type: "message_update",
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, id: "a", toolName },
		});
		// Pi closes the model message before execution. ACP and Codex close after the tool.
		if (pi) send({ type: "message_end", message });
		send({ type: "tool_execution_start", toolName, toolCallId: "a", args });
		expect(render(state)).toContain(">npm test</span>");
		vi.advanceTimersByTime(3000);
		send({ type: "tool_execution_end", toolName, toolCallId: "a", durationMs: result.durationMs });
		if (!pi) send({ type: "message_end", message });
		const messages = pi ? [message, result] : [result, message];
		const history = { items: itemsFromMessages(messages), tools: toolsFromMessages(messages), streaming: null };
		for (const view of [state, history]) {
			const html = render(view);
			expect(html).toContain(">已思考 1 轮，执行命令 1 次</span>");
			expect(html).not.toMatch(/用时|耗时|data-role="elapsed"|tool-duration|data-running/);
		}
	});

	it("does not show a per-reply elapsed time even on a text-only reply", () => {
		const items = itemsFromMessages([{ ...message, content: [{ type: "text", text: "done" }] }]);
		const html = render({ items, tools: {}, streaming: null });
		expect(html).toContain("message-footer");
		expect(html).not.toMatch(/data-role="elapsed"|耗时/);
	});
});
