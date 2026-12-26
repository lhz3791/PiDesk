import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AgentEvent } from "@shared/protocol/types";

import { ToolBlocks, TranscriptToolsContext } from "../src/renderer/src/features/chat/components/ToolBlocks";
import {
	applyToolPatches,
	reduceEvent,
	toolsFromMessages,
	type ToolRun,
} from "../src/renderer/src/features/chat/lib/transcript";

describe("OpenCode tool inputs", () => {
	it.each([
		["shell", { cwd: "/w", command: "echo hello", description: "test" }, "echo hello"],
		["bash", { cmd: "ls", description: "list files" }, "ls"],
		["read", { path: "/w/main.rs" }, "/w/main.rs"],
		["read", { filePath: "/w/main.rs", description: "inspect" }, "/w/main.rs"],
		["glob", { pattern: "**/*.ts", path: "/w" }, "**/*.ts"],
		["grep", { pattern: "TODO", path: "/w" }, "TODO"],
	] as const)("shows late %s input while running and after completion", (name, args, summary) => {
		let tools: Record<string, ToolRun> = {};
		const send = (event: AgentEvent) => {
			tools = applyToolPatches(tools, reduceEvent(event, null).toolPatches ?? []);
		};
		const render = () =>
			renderToStaticMarkup(createElement(ToolBlocks, { calls: [{ name, id: "a" }], tools, latestId: "a" }));
		const call = { toolCallId: "a", toolName: name };
		send({ type: "tool_execution_start", ...call, args: name === "shell" ? { cwd: "/w" } : {} });
		send({ type: "tool_execution_update", ...call, partialResult: { content: [{ type: "text", text: "partial" }] } });
		send({ type: "tool_execution_update", ...call, args });
		expect(tools.a).toMatchObject({ status: "running", output: "partial" });
		expect(render()).toContain(`class="tool-summary" title="${summary}">${summary}</span>`);
		send({ type: "tool_execution_end", ...call, result: { content: [{ type: "text", text: "done" }] } });
		expect(tools.a).toMatchObject({ status: "success", output: "done" });
		expect(render()).toContain(`${name} ${summary}"`);
	});
});

describe("Pi and Codex tool inputs", () => {
	it.each([
		["Pi", "read", { path: "example.txt" }, "example.txt"],
		["Pi", "find", { pattern: "*.txt" }, "*.txt"],
		["Pi", "grep", { pattern: "PiDesk" }, "PiDesk"],
		["Pi", "bash", { command: "echo hello" }, "echo hello"],
		[
			"Codex",
			"bash",
			{ cwd: "/w", command: "/bin/bash -lc 'cat example.txt'" },
			"/bin/bash -lc &#x27;cat example.txt&#x27;",
		],
	] as const)("keeps the %s %s summary across output updates and replay", (_agent, name, args, summary) => {
		const call = { toolCallId: "a", toolName: name };
		const start = reduceEvent({ type: "tool_execution_start", ...call, args }, null);
		const partial = reduceEvent(
			{ type: "tool_execution_update", ...call, partialResult: { content: [{ type: "text", text: "partial" }] } },
			null,
		);
		const tools = applyToolPatches({}, [...(start.toolPatches ?? []), ...(partial.toolPatches ?? [])]);
		const running = renderToStaticMarkup(
			createElement(ToolBlocks, { calls: [{ name, id: "a" }], tools, latestId: "a" }),
		);
		expect(running).toContain(`>${summary}</span>`);

		// Saved results hold only output. The assistant block supplies the input.
		const history = toolsFromMessages([{ role: "toolResult", ...call, content: [], isError: false, timestamp: 1 }]);
		const settled = renderToStaticMarkup(
			createElement(
				TranscriptToolsContext.Provider,
				{ value: history },
				createElement(ToolBlocks, { calls: [{ type: "toolCall", id: "a", name, arguments: args }] }),
			),
		);
		expect(settled).toContain(`${name} ${summary}"`);
	});
});
