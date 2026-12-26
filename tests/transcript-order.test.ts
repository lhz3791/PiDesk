import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AssistantMessage, AssistantStreamEvent } from "@shared/protocol/types";
import { StreamingItem, TranscriptItemView } from "../src/renderer/src/features/chat/components/Transcript";
import {
	activeStreamingBlock,
	createStreamingState,
	interruptedItem,
	itemsFromMessages,
	reduceEvent,
	type StreamingState,
} from "../src/renderer/src/features/chat/lib/transcript";
import { displayParts } from "../src/renderer/src/features/chat/lib/activity";
import { emptyPaneView, foldPaneEvent } from "../src/renderer/src/features/split/model";

type LiveProps = NonNullable<Parameters<typeof StreamingItem>[0]>;

const message: AssistantMessage = {
	role: "assistant",
	api: "codex-app-server",
	provider: "openai",
	model: "test",
	content: [
		{ type: "text", text: "Checking layout" },
		{ type: "toolCall", id: "one", name: "scanFiles", arguments: {} },
		{ type: "toolCall", id: "two", name: "readStyles", arguments: {} },
		{ type: "text", text: "Testing changes" },
		{ type: "thinking", thinking: "Check the build" },
		{ type: "toolCall", id: "three", name: "runBuild", arguments: {} },
		{ type: "text", text: "All done" },
	],
	usage: {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	timestamp: 1,
	stopReason: "stop",
};

function update(state: StreamingState, assistantMessageEvent: AssistantStreamEvent) {
	return reduceEvent({ type: "message_update", assistantMessageEvent }, state).streaming!;
}

function expectOrder(html: string) {
	// A folded group exposes the tool sequence through the wrench's accessible
	// label. Ignore the duplicate tooltip and the current running command.
	expect(html).not.toContain("Check the build");
	expect(html.match(/class="tool-chip-header"/g)).toHaveLength(2);
	const text = html
		.replace(/<button[^>]*class="tool-chip-header"[^>]*>.*?aria-label="([^"]+)"[^>]*>.*?<\/button>/gs, "$1")
		.replace(/<[^>]*>/g, "");
	const labels = ["Checking layout", "scanFiles", "readStyles", "Testing changes", "runBuild", "All done"];
	let previous = -1;
	for (const label of labels) {
		const position = text.indexOf(label);
		expect(position, label).toBeGreaterThan(previous);
		expect(text.lastIndexOf(label), label).toBe(position);
		previous = position;
	}
}

describe("interleaved assistant messages", () => {
	it("renders the same sequence during streaming, at message end, and on reopening", () => {
		let state = createStreamingState();
		for (const [contentIndex, block] of message.content.entries()) {
			if (block.type === "toolCall") {
				state = update(state, { type: "toolcall_start", contentIndex, id: block.id, toolName: block.name });
				state = update(state, { type: "toolcall_delta", contentIndex, delta: "{}" });
			} else if (block.type === "thinking") {
				state = update(state, { type: "thinking_delta", contentIndex, delta: block.thinking });
				expect(activeStreamingBlock(state, () => false)?.kind).toBe("thinking");
			} else {
				state = update(state, { type: "text_delta", contentIndex, delta: block.text.slice(0, 3) });
				state = update(state, { type: "text_delta", contentIndex, delta: block.text.slice(3) });
			}
		}
		expect(activeStreamingBlock(state, () => false)).toBeUndefined();
		expectOrder(renderToStaticMarkup(createElement<LiveProps>(StreamingItem, { streaming: state, tools: {} })));
		const settled = reduceEvent({ type: "message_end", message }, state);
		expect(settled.streaming).toBeNull();
		for (const items of [settled.append!, itemsFromMessages([message])]) {
			expect(items).toHaveLength(1);
			const item = items[0]!;
			expect(item.text).toBe("Checking layout\n\nTesting changes\n\nAll done");
			expectOrder(renderToStaticMarkup(createElement(TranscriptItemView, { item })));
			expect(displayParts(item)[3]).toMatchObject({
				type: "activity",
				entries: [{ thought: "Check the build" }, { id: "three" }],
			});
		}
	});

	it("keeps completed tools in place if the stream ends without a final message", () => {
		let state = createStreamingState();
		state = update(state, { type: "text_delta", contentIndex: 0, delta: "Before call" });
		state = update(state, { type: "toolcall_start", contentIndex: 1, id: "one", toolName: "scanFiles" });
		state = update(state, { type: "text_delta", contentIndex: 2, delta: "After call" });
		state = update(state, { type: "toolcall_start", contentIndex: 3, id: "two", toolName: "unfinished" });
		const item = interruptedItem(state, {
			one: { toolCallId: "one", toolName: "scanFiles", args: {}, status: "success", output: "ok", startedAt: 1 },
		});
		const html = renderToStaticMarkup(createElement(TranscriptItemView, { item }));
		expect(html).toMatch(/Before call.*scanFiles.*After call/s);
		expect(html).not.toContain("unfinished");
	});

	it("applies late block completions to their own index and preserves later text", () => {
		let state = createStreamingState();
		state = update(state, { type: "text_delta", contentIndex: 0, delta: "draft" });
		state = update(state, { type: "text_delta", contentIndex: 2, delta: "partial" });
		state = update(state, { type: "toolcall_start", contentIndex: 1, id: "one", toolName: "scanFiles" });
		state = update(state, { type: "text_end", contentIndex: 0, content: "Before call" });
		state = update(state, { type: "text_end", contentIndex: 2, content: "After call" });
		const html = renderToStaticMarkup(createElement<LiveProps>(StreamingItem, { streaming: state }));
		expect(html).toMatch(/Before call.*scanFiles.*After call/s);
		expect(html).not.toMatch(/draft|partial/);
	});

	it("preserves entryId on echoed user messages inside split panes", () => {
		const view = emptyPaneView();
		const next = foldPaneEvent(
			view,
			{
				type: "message_end",
				message: {
					role: "user",
					entryId: "turn-42",
					content: [{ type: "text", text: "inspect diff" }],
					timestamp: 5,
				},
			},
			5,
		);
		expect(next.items[0]).toMatchObject({ kind: "user", entryId: "turn-42", text: "inspect diff" });
	});
});
