import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AssistantStreamEvent } from "@shared/protocol/types";
import {
	StreamingItem,
	TranscriptItemView,
	TranscriptList,
} from "../src/renderer/src/features/chat/components/Transcript";
import { displayParts } from "../src/renderer/src/features/chat/lib/activity";
import { groupToolRows } from "../src/renderer/src/features/chat/lib/tool-groups";
import { streamPreview } from "../src/renderer/src/features/chat/lib/stream-preview";
import {
	createStreamingState,
	interruptedItem,
	reduceEvent,
	type StreamingState,
} from "../src/renderer/src/features/chat/lib/transcript";

function update(streaming: StreamingState, assistantMessageEvent: AssistantStreamEvent) {
	return reduceEvent({ type: "message_update", assistantMessageEvent }, streaming).streaming!;
}

function thought(contentIndex = 0, stream = createStreamingState()) {
	return update(stream, { type: "thinking_delta", contentIndex, delta: "step " + contentIndex });
}

function headings(streaming: StreamingState) {
	const html = renderToStaticMarkup(
		createElement<NonNullable<Parameters<typeof StreamingItem>[0]>>(StreamingItem, { streaming, tools: {} }),
	);
	expect(html).not.toMatch(/thinking-body|tool-group-items|aria-expanded="true"/);
	return [...html.matchAll(/<span class="tool-summary"[^>]*>([^<]+)<\/span>/g)].map((match) => match[1]);
}

const live = expect.stringMatching(/^思考中，用时/);
const past = expect.stringMatching(/^已思考/);

describe("thinking disclosure lifecycle", () => {
	it("repaints a Pi thinking_end even when its text repeats the final delta", () => {
		vi.useFakeTimers();
		try {
			const draw = vi.fn();
			const preview = streamPreview(draw);
			const stream = thought();
			preview.update(stream);
			expect(headings(stream)).toEqual([live]);
			preview.update(update(stream, { type: "thinking_end", contentIndex: 0, content: "step 0" }));
			vi.runAllTimers();
			expect(draw).toHaveBeenCalledTimes(2);
			const final = draw.mock.lastCall![0];
			expect(headings(final)).toEqual([past]);
			expect(final.thinking).toBe("step 0");
		} finally {
			vi.useRealTimers();
		}
	});

	it("only marks the current thought live across successive tool calls and late snapshots", () => {
		let stream = thought();
		for (const contentIndex of [1, 3, 5]) {
			stream = update(stream, { type: "toolcall_start", id: "call" + contentIndex, toolName: "read", contentIndex });
			expect(headings(stream)).toEqual([expect.stringMatching(/次工具调用/)]);
			stream = thought(contentIndex + 1, stream);
			stream = update(stream, { type: "thinking_end", contentIndex: contentIndex - 1, content: "final" });
			expect(headings(stream)).toEqual([live]);
		}
		const final = update(stream, { type: "text_delta", contentIndex: 7, delta: "answer" });
		expect(headings(final)).toEqual(["3 次工具调用"]);
		expect(displayParts(final)[0]).toMatchObject({
			entries: [
				{ thought: "final" },
				{ id: "call1" },
				{ thought: "final" },
				{ id: "call3" },
				{ thought: "final" },
				{ id: "call5" },
				{ thought: "step 6" },
			],
		});
	});

	it.each([
		{ type: "thinking_end", contentIndex: 0, content: "" },
		{ type: "text_start", contentIndex: 1 },
		{ type: "text_delta", contentIndex: 1, delta: "answer" },
		{ type: "done", reason: "stop" },
		{ type: "error", reason: "aborted" },
	] as const)("folds on $type without losing the text", (event) => {
		const stream = update(thought(), event);
		expect(headings(stream)).toEqual([past]);
		expect(stream.thinking).toBe("step 0");
	});

	it("never marks a final-only snapshot or interrupted history as active", () => {
		const stream = update(createStreamingState(), { type: "thinking_end", contentIndex: 0, content: "final" });
		expect(headings(stream)).toEqual(["已思考 1 轮"]);
		const html = renderToStaticMarkup(createElement(TranscriptItemView, { item: interruptedItem(thought(), {}) }));
		expect(html).toContain("已思考");
		expect(html).not.toContain("step 0");
		expect(html).not.toMatch(/思考中|thinking…|<details[^>]*open/);
	});

	it("starts at the thinking signal and restarts after tools without timing old snapshots", () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(1000);
			let state = update(createStreamingState(), { type: "thinking_start", contentIndex: 0 });
			expect(headings(state)).toEqual(["思考中，用时不到 1 秒"]);
			vi.advanceTimersByTime(8100);
			state = thought(0, state);
			expect(headings(state)).toEqual(["思考中，用时 8 秒"]);
			state = update(state, { type: "toolcall_start", contentIndex: 1, id: "a", toolName: "bash" });
			state = thought(2, state);
			vi.advanceTimersByTime(61_000);
			state = update(state, { type: "thinking_end", contentIndex: 0, content: "late" });
			expect(headings(state)).toEqual(["思考中，用时 1 分 1 秒"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("folds Pi's settled and in-flight messages into the same row through all three phases", () => {
		const items = ["a", "b", "c"].map((id) => ({
			kind: "assistant" as const,
			id,
			timestamp: 1,
			thinking: "plan " + id,
			blocks: [{ type: "toolCall" as const, id, name: "bash", arguments: {} }],
		}));
		const { rows, owner } = groupToolRows(items);
		expect(rows).toHaveLength(1);
		expect(owner.get("b")).toBe("a");
		expect(displayParts(rows[0]!)[0]).toMatchObject({
			entries: [
				{ thought: "plan a" },
				{ id: "a" },
				{ thought: "plan b" },
				{ id: "b" },
				{ thought: "plan c" },
				{ id: "c" },
			],
		});
		const tools = Object.fromEntries(
			["a", "b", "c", "d"].map((id) => [
				id,
				{
					status: "success" as const,
					toolCallId: id,
					toolName: "bash",
					args: { command: "npm test" },
					output: "ok",
					startedAt: 1,
				},
			]),
		);
		const render = (streaming: StreamingState, running = false) => {
			const runs = running ? { ...tools, d: { ...tools.d, status: "running" as const } } : tools;
			const html = renderToStaticMarkup(
				createElement(TranscriptList, { items, live: { streaming, tools: runs }, containerRef: { current: null } }),
			);
			expect(html.match(/class="tool-chip-header"/g)).toHaveLength(1);
			expect(html).not.toMatch(/plan |step |tool-group-items/);
			return html.replace(/<[^>]+>/g, "");
		};
		const state = thought();
		expect(render(state)).toMatch(/^思考中，用时/);
		const withCall = update(state, { type: "toolcall_start", contentIndex: 1, id: "d", toolName: "bash" });
		expect(render(withCall, true)).toBe("npm test");
		expect(render(withCall)).toBe("已思考 4 轮，执行命令 4 次");
		expect(render(update(withCall, { type: "text_delta", contentIndex: 2, delta: "answer" }))).toBe(
			"已思考 4 轮，执行命令 4 次answer",
		);
		expect(items[0]?.blocks).toHaveLength(1);
	});
});
