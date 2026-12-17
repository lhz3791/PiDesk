import { describe, expect, it } from "vitest";

import type { AgentEvent, AssistantMessage, TranscriptMessage } from "@shared/protocol/types";

import {
	applyToolPatches,
	activeBlock,
	activeStreamingBlock,
	createStreamingState,
	itemsFromMessages,
	reduceEvent,
	textOfContent,
	toolsFromMessages,
	type StreamingState,
} from "../src/renderer/src/features/chat/lib/transcript";

function assistantMessage(content: AssistantMessage["content"], stopReason = "stop"): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "test",
		model: "test-model",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
		},
		stopReason,
		timestamp: 1_700_000_000_000,
	};
}

function feed(events: AgentEvent[], initial: StreamingState | null = null) {
	let streaming = initial;
	const appended: string[] = [];
	const patches: string[] = [];
	for (const event of events) {
		const reduction = reduceEvent(event, streaming);
		if (reduction.streaming !== undefined) streaming = reduction.streaming;
		for (const item of reduction.append ?? []) appended.push(`${item.kind}:${item.text ?? ""}`);
		for (const patch of reduction.toolPatches ?? []) patches.push(`${patch.toolCallId}:${patch.status ?? ""}`);
	}
	return { streaming, appended, patches };
}

describe("textOfContent", () => {
	it("joins text blocks and ignores images", () => {
		expect(
			textOfContent([
				{ type: "text", text: "a" },
				{ type: "image", data: "x", mimeType: "image/png" },
				{ type: "text", text: "b" },
			]),
		).toBe("a\nb");
	});

	it("returns string content unchanged", () => {
		expect(textOfContent("hello")).toBe("hello");
	});
});

describe("reduceEvent", () => {
	it("accumulates text and thinking deltas", () => {
		const { streaming } = feed([
			{ type: "message_start", message: assistantMessage([]) },
			{ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "hm" } },
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Hel" } },
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "lo" } },
		]);
		expect(streaming?.text).toBe("Hello");
		expect(streaming?.thinking).toBe("hm");
	});

	it("prefers authoritative content from text_end", () => {
		const { streaming } = feed([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial" } },
			{ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "final" } },
		]);
		expect(streaming?.text).toBe("final");
	});

	it("counts native argument progress and ordinary deltas in the same block", () => {
		const { streaming } = feed([
			{
				type: "message_update",
				assistantMessageEvent: { type: "toolcall_start", contentIndex: 2, id: "x", toolName: "write" },
			},
			{ type: "message_update", assistantMessageEvent: { type: "toolcall_progress", contentIndex: 2, chars: 12000 } },
			{ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: "😃" } },
		]);
		expect(streaming?.toolCalls[2]).toEqual({ id: "x", name: "write", argsChars: 12002 });
	});

	it("tracks streamed tool calls by content index", () => {
		const { streaming } = feed([
			{
				type: "message_update",
				assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, id: "call_1", toolName: "bash" },
			},
			{
				type: "message_update",
				assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"command":' },
			},
			{ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '"ls"}' } },
		]);
		expect(streaming?.toolCalls[1]).toEqual({ id: "call_1", name: "bash", argsChars: '{"command":"ls"}'.length });
	});

	it("keeps the provider error a stream died on, preferring its message over the reason", () => {
		const { streaming } = feed([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial" } },
			{
				type: "message_update",
				assistantMessageEvent: { type: "error", reason: "provider_error", error: "429 rate limited" },
			},
		]);
		// The partial output survives alongside the reason; both belong to the
		// message that will settle out of them.
		expect(streaming?.text).toBe("partial");
		expect(streaming?.streamError).toBe("429 rate limited");
	});

	it("falls back to the bare reason when the provider sent no message", () => {
		const { streaming } = feed([
			{ type: "message_update", assistantMessageEvent: { type: "error", reason: "aborted" } },
		]);
		expect(streaming?.streamError).toBe("aborted");
	});

	it("replaces the stream with the settled assistant message", () => {
		const settled = assistantMessage([{ type: "text", text: "Done" }]);
		const { streaming, appended } = feed(
			[
				{ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Do" } },
				{ type: "message_end", message: settled },
			],
			null,
		);
		expect(streaming).toBeNull();
		expect(appended).toEqual(["assistant:Done"]);
	});

	it("reports the user echo instead of appending a duplicate", () => {
		const message: TranscriptMessage = { role: "user", content: "hi", timestamp: 42 };
		const reduction = reduceEvent({ type: "message_end", message }, null);
		expect(reduction.append).toBeUndefined();
		expect(reduction.userEcho).toEqual({ text: "hi", timestamp: 42 });
	});

	it("ignores system messages", () => {
		const reduction = reduceEvent(
			{ type: "message_end", message: { role: "system", content: "prompt", timestamp: 1 } },
			null,
		);
		expect(reduction.append).toEqual([]);
	});

	it("maps tool execution lifecycle to patches", () => {
		const { patches } = feed([
			{ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "ls" } },
			{
				type: "tool_execution_update",
				toolCallId: "c1",
				toolName: "bash",
				args: {},
				partialResult: { content: [{ type: "text", text: "partial" }] },
			},
			{
				type: "tool_execution_end",
				toolCallId: "c1",
				toolName: "bash",
				result: { content: [{ type: "text", text: "ok" }] },
				isError: false,
			},
		]);
		expect(patches).toEqual(["c1:running", "c1:", "c1:success"]);
	});
});

describe("applyToolPatches", () => {
	it("creates then updates a tool run", () => {
		const started = applyToolPatches({}, [
			{ toolCallId: "c1", toolName: "read", args: { path: "/a" }, status: "running" },
		]);
		expect(started.c1).toMatchObject({ toolName: "read", status: "running", args: { path: "/a" } });

		const finished = applyToolPatches(started, [{ toolCallId: "c1", status: "error", output: "boom", durationMs: 12 }]);
		expect(finished.c1).toMatchObject({ status: "error", output: "boom", durationMs: 12, args: { path: "/a" } });
	});

	it("truncates very large outputs", () => {
		const big = "x".repeat(25_000);
		const tools = applyToolPatches({}, [{ toolCallId: "c1", toolName: "bash", status: "success", output: big }]);
		expect(tools.c1.output.length).toBeLessThan(big.length);
		expect(tools.c1.output).toContain("truncated in view");
	});
});

describe("tool result images", () => {
	const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };

	it("keeps image blocks out of the text output when loading a session", () => {
		const tools = toolsFromMessages([
			{
				role: "toolResult",
				toolCallId: "c1",
				toolName: "read",
				content: [{ type: "text", text: "Read image file" }, image],
				isError: false,
				timestamp: 1,
			},
		]);
		expect(tools.c1.output).toBe("Read image file");
		expect(tools.c1.images).toEqual([image]);
	});

	it("carries images from tool_execution_end into the tool run", () => {
		const reduction = reduceEvent(
			{
				type: "tool_execution_end",
				toolCallId: "c1",
				toolName: "read",
				result: { content: [{ type: "text", text: "ok" }, image] },
				isError: false,
			},
			null,
		);
		const tools = applyToolPatches({}, reduction.toolPatches ?? []);
		expect(tools.c1.output).toBe("ok");
		expect(tools.c1.images).toEqual([image]);
	});
});

describe("settled message conversion", () => {
	it("skips system prompts and tool results but keeps tool runs", () => {
		const messages: TranscriptMessage[] = [
			{ role: "system", content: "prompt", timestamp: 1 },
			{ role: "user", content: [{ type: "text", text: "list files" }], timestamp: 2 },
			assistantMessage([
				{ type: "thinking", thinking: "reasoning" },
				{ type: "text", text: "Running ls" },
				{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } },
			]),
			{
				role: "toolResult",
				toolCallId: "call_1",
				toolName: "bash",
				content: [{ type: "text", text: "a.txt" }],
				isError: false,
				timestamp: 3,
			},
		];

		const items = itemsFromMessages(messages);
		expect(items.map((item) => item.kind)).toEqual(["user", "assistant"]);
		expect(items[1].text).toBe("Running ls");
		expect(items[1].thinking).toBe("reasoning");
		expect(items[1].blocks?.some((block) => block.type === "toolCall")).toBe(true);

		const tools = toolsFromMessages(messages);
		expect(tools.call_1).toMatchObject({ toolName: "bash", status: "success", output: "a.txt" });
	});

	it("converts bash and compaction messages", () => {
		const items = itemsFromMessages([
			{
				role: "bashExecution",
				command: "ls",
				output: "a.txt",
				exitCode: 0,
				cancelled: false,
				truncated: false,
				timestamp: 1,
			},
			{ role: "compactionSummary", summary: "s", tokensBefore: 1000, timestamp: 2 },
		]);
		expect(items[0]).toMatchObject({ kind: "bash", text: "$ ls\na.txt" });
		expect(items[1].kind).toBe("notice");
	});
});

describe("bounded tool payloads", () => {
	it("truncates a huge tool result when restoring a session", () => {
		const tools = toolsFromMessages([
			{
				role: "toolResult",
				toolCallId: "c1",
				toolName: "read",
				content: [{ type: "text", text: "x".repeat(25_000) }],
				isError: false,
				timestamp: 1,
			},
		]);
		expect(tools.c1.output.length).toBeLessThan(25_000);
		expect(tools.c1.output).toContain("truncated in view");
	});

	it("truncates huge tool-call arguments kept as blocks", () => {
		const items = itemsFromMessages([
			assistantMessage([
				{ type: "toolCall", id: "call_1", name: "write", arguments: { path: "a.ts", content: "x".repeat(25_000) } },
			]),
		]);
		const block = items[0].blocks![0];
		expect(String(block.arguments.content).length).toBeLessThan(25_000);
		expect(block.arguments.path).toBe("a.ts");
	});

	it("truncates huge arguments arriving live", () => {
		const tools = applyToolPatches({}, [
			{ toolCallId: "c1", toolName: "write", args: { content: "y".repeat(25_000) }, status: "running", output: "" },
		]);
		expect(String(tools.c1.args.content).length).toBeLessThan(25_000);
	});

	it("bounds nested argument values as well", () => {
		const tools = applyToolPatches({}, [
			{
				toolCallId: "c1",
				toolName: "todo",
				args: { items: [{ notes: "z".repeat(25_000) }] },
				status: "running",
				output: "",
			},
		]);
		const args = tools.c1.args as { items: Array<{ notes: string }> };
		expect(args.items[0].notes.length).toBeLessThan(25_000);
	});
});

describe("activeBlock", () => {
	const tool = (id: string) => ({ type: "toolCall" as const, id, name: "bash", arguments: {} });

	it("points at the newest tool call", () => {
		const items = [
			{ id: "a", thinking: "first", blocks: [tool("call_1")], lastBlock: "toolCall" as const },
			{ id: "b", blocks: [tool("call_2")], lastBlock: "toolCall" as const },
		];
		expect(activeBlock(items)).toEqual({ kind: "tool", id: "call_2" });
	});

	it("points at the reasoning when it came last", () => {
		const items = [
			{ id: "a", blocks: [tool("call_1")], lastBlock: "toolCall" as const },
			{ id: "b", blocks: [tool("call_2")], lastBlock: "thinking" as const },
		];
		expect(activeBlock(items)).toEqual({ kind: "thinking", id: "b" });
	});

	it("unfolds nothing when the newest activity is plain text", () => {
		const items = [
			{ id: "a", blocks: [tool("call_1")], lastBlock: "toolCall" as const },
			{ id: "b", blocks: [], lastBlock: "text" as const },
		];
		expect(activeBlock(items)).toBeUndefined();
	});

	it("falls back to reasoning stored on the item", () => {
		expect(activeBlock([{ id: "a", thinking: "only" }])).toEqual({ kind: "thinking", id: "a" });
		expect(activeBlock([{ id: "a", thinking: "   " }])).toBeUndefined();
	});

	it("unfolds nothing while the last call has no id yet", () => {
		expect(
			activeBlock([{ id: "a", blocks: [tool("call_1"), tool("")], lastBlock: "toolCall" as const }]),
		).toBeUndefined();
	});

	it("ignores user turns when looking for the newest activity", () => {
		const items = [
			{ id: "a", kind: "assistant" as const, blocks: [tool("call_1")], lastBlock: "toolCall" as const },
			{ id: "b", kind: "user" as const },
		];
		expect(activeBlock(items)).toEqual({ kind: "tool", id: "call_1" });
	});

	it("keeps only tool calls on settled items, so text is not held twice", () => {
		const items = itemsFromMessages([
			assistantMessage([
				{ type: "thinking", thinking: "reasoning" },
				{ type: "text", text: "answer" },
				{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } },
			]),
		]);
		expect(items[0].blocks?.map((block) => block.type)).toEqual(["toolCall"]);
		expect(items[0].lastBlock).toBe("toolCall");
		expect(items[0].text).toBe("answer");
		expect(items[0].thinking).toBe("reasoning");
	});
});

describe("activeStreamingBlock", () => {
	const running = () => true;
	const finished = () => false;

	it("follows a running tool call", () => {
		const streaming: StreamingState = {
			...createStreamingState(),
			itemId: "stream",
			thinking: "started",
			toolCalls: { 0: { id: "call_live", name: "bash", argsChars: 0 } },
		};
		expect(activeStreamingBlock(streaming, running)).toEqual({ kind: "tool", id: "call_live" });
	});

	it("follows the reasoning once the tool call settled", () => {
		const streaming: StreamingState = {
			...createStreamingState(),
			itemId: "stream",
			thinking: "next thought",
			toolCalls: { 0: { id: "call_live", name: "bash", argsChars: 0 } },
		};
		expect(activeStreamingBlock(streaming, finished)).toEqual({ kind: "thinking", id: "stream" });
	});

	it("keeps the last call of the turn when no reasoning follows", () => {
		const streaming: StreamingState = {
			...createStreamingState(),
			itemId: "stream",
			toolCalls: { 0: { id: "call_live", name: "bash", argsChars: 0 } },
		};
		expect(activeStreamingBlock(streaming, finished)).toEqual({ kind: "tool", id: "call_live" });
	});

	it("unfolds nothing once the model writes prose", () => {
		const streaming: StreamingState = { ...createStreamingState(), itemId: "stream", text: "hi", thinking: "earlier" };
		expect(activeStreamingBlock(streaming, finished)).toBeUndefined();
	});
});
