import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AssistantMessage, AssistantStreamEvent } from "@shared/protocol/types";
import { TranscriptList, TranscriptToolsContext } from "../src/renderer/src/features/chat/components/Transcript";
import {
	createStreamingState,
	reduceEvent,
	type StreamingState,
	type TranscriptItem,
	type ToolRun,
} from "../src/renderer/src/features/chat/lib/transcript";

function update(stream: StreamingState, assistantMessageEvent: AssistantStreamEvent) {
	return reduceEvent({ type: "message_update", assistantMessageEvent }, stream).streaming!;
}

const call = (id: string) => ({ id, type: "toolCall" as const, name: "bash", arguments: { command: "npm test" } });
const thought = { type: "thinking" as const, thinking: "plan" };
function finish(stream: StreamingState, content: AssistantMessage["content"]) {
	const message: AssistantMessage = {
		role: "assistant",
		api: "test",
		model: "test",
		provider: "test",
		timestamp: 1,
		durationMs: 999000,
		stopReason: "stop",
		content,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
	return reduceEvent({ type: "message_end", message }, stream).append![0]!;
}
function run(id: string, status: ToolRun["status"] = "success"): ToolRun {
	return { toolCallId: id, toolName: "bash", status, output: "ok", args: {}, startedAt: 10 };
}
function row(items: TranscriptItem[], tools: Record<string, ToolRun> = {}) {
	const html = renderToStaticMarkup(
		createElement(
			TranscriptToolsContext.Provider,
			{ value: tools },
			createElement(TranscriptList, { items, containerRef: { current: null } }),
		),
	);
	const icons = [...html.matchAll(/<svg.*?<\/svg>/g)].map((m) => m[0]);
	const labels = [...html.matchAll(/class="tool-summary"[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
	return { icons, labels, html };
}

afterEach(() => {
	vi.useRealTimers();
});

describe("completed activities", () => {
	it("uses the checklist and a comma only when a mixed group settles", () => {
		vi.useFakeTimers();
		let stream = update(createStreamingState(), { type: "thinking_start", contentIndex: 0 });
		vi.advanceTimersByTime(48000);
		stream = update(stream, { type: "thinking_end", contentIndex: 0, content: "plan" });
		vi.advanceTimersByTime(50000);
		const first = finish(stream, [thought, call("a")]);
		let second = update(createStreamingState(), { type: "thinking_delta", contentIndex: 0, delta: "plan" });
		vi.advanceTimersByTime(90000);
		second = update(second, { type: "toolcall_start", contentIndex: 1, id: "b", toolName: "bash" });
		vi.advanceTimersByTime(40000);
		second = update(second, { type: "thinking_end", contentIndex: 0, content: "late" });
		const items = [first, finish(second, [thought, call("b")])];
		const tools = { a: run("a"), b: run("b") };
		const done = row(items, tools);
		expect(done.labels).toEqual(["已思考 2 轮，执行命令 2 次"]);
		expect(done.icons).toHaveLength(1);
		expect(done.icons[0]).toContain("M3 5h17");
		expect(done.html).not.toContain("data-running");
		const active = row(items, { ...tools, b: run("b", "running") });
		expect(active.labels).toEqual(["npm test"]);
		expect(active.html).toContain('data-running="true"');
		const pure = row([{ ...first, thinking: undefined, order: undefined, blocks: [call("a")] }], tools);
		expect(active.icons).toEqual(pure.icons);
		expect(row(items, { a: tools.a }).icons).toEqual(pure.icons);
		expect(pure.labels).toEqual(["已执行命令 1 次"]);
	});

	it("keeps the brain for thought-only groups and stops counting on message_end", () => {
		vi.useFakeTimers();
		const s = update(createStreamingState(), { type: "thinking_delta", contentIndex: 0, delta: "plan" });
		vi.advanceTimersByTime(7250);
		const item = finish(s, [thought]);
		vi.advanceTimersByTime(30000);
		const done = row([item]);
		expect(done.icons[0]).toContain("M12 5a3");
		expect(done.labels).toEqual(["已思考 1 轮"]);
		expect(row([item, { ...item, id: "next" }]).labels).toEqual(["已思考 2 轮"]);
	});

	it("counts only the thoughts before each prose boundary and ignores tool waits", () => {
		vi.useFakeTimers();
		let stream = createStreamingState();
		const content = [thought, call("a"), thought, { type: "text" as const, text: "more" }, thought, call("b")];
		for (const [contentIndex, part] of content.entries()) {
			if (part.type === "thinking") {
				stream = update(stream, { type: "thinking_delta", contentIndex, delta: "plan" });
				vi.advanceTimersByTime(1450);
			} else if (part.type === "toolCall") {
				stream = update(stream, { type: "toolcall_start", contentIndex, id: part.id, toolName: part.name });
				vi.advanceTimersByTime(41000);
			} else stream = update(stream, { type: "text_delta", contentIndex, delta: "more" });
		}
		const item = finish(stream, content);
		const tools = { a: run("a"), b: run("b") };
		expect(row([item], tools).labels).toEqual(["已思考 2 轮，执行命令 1 次", "已思考 1 轮，执行命令 1 次"]);
	});
});
