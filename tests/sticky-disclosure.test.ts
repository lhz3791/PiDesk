import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AgentEvent } from "@shared/protocol/types";

import { ToolBlocks } from "../src/renderer/src/features/chat/components/ToolBlocks";
import { ToolDisclosures } from "../src/renderer/src/features/chat/components/ToolDisclosures";
import {
	COLLAPSE_RESTORE_TOP_PX,
	collapseRestoreDelta,
	isDisclosureStuck,
} from "../src/renderer/src/features/chat/lib/sticky-disclosure";
import { EXPANDING_DISCLOSURE_SELECTOR } from "../src/renderer/src/features/chat/lib/use-stick-to-bottom";
import { groupToolRows } from "../src/renderer/src/features/chat/lib/tool-groups";
import {
	applyToolPatches,
	reduceEvent,
	toolsFromMessages,
	type ToolRun,
	type TranscriptItem,
} from "../src/renderer/src/features/chat/lib/transcript";

function call(id: string, name = "read") {
	return { id, name, type: "toolCall" as const, arguments: { path: `/${id}.ts` } };
}

function run(id: string, status: ToolRun["status"] = "success"): ToolRun {
	return { toolCallId: id, toolName: "read", args: {}, status, output: "result", startedAt: 1 };
}

describe("sticky disclosure geometry", () => {
	it("tracks stuck state flush against the transcript viewport top edge", () => {
		const viewportTop = 48;
		expect(isDisclosureStuck({ viewportTop, chipTop: viewportTop, chipBottom: viewportTop + 400 })).toBe(false);
		expect(isDisclosureStuck({ viewportTop, chipTop: viewportTop - 1, chipBottom: viewportTop + 400 })).toBe(false);
		expect(isDisclosureStuck({ viewportTop, chipTop: viewportTop - 2, chipBottom: viewportTop + 400 })).toBe(true);
		expect(isDisclosureStuck({ viewportTop, chipTop: viewportTop - 500, chipBottom: viewportTop + 4 })).toBe(true);
		expect(isDisclosureStuck({ viewportTop, chipTop: viewportTop - 500, chipBottom: viewportTop })).toBe(false);
	});

	it("restores scrollTop so a collapsed stuck header lands at the top offset", () => {
		const viewportTop = 48;
		expect(collapseRestoreDelta(viewportTop, viewportTop - 300)).toBe(-300 - COLLAPSE_RESTORE_TOP_PX);
		expect(collapseRestoreDelta(viewportTop, viewportTop + COLLAPSE_RESTORE_TOP_PX)).toBe(0);
		expect(collapseRestoreDelta(viewportTop, viewportTop + 80)).toBe(0);
	});

	it("targets only collapsed disclosures so expanding grows downward without auto-scroll", () => {
		expect(EXPANDING_DISCLOSURE_SELECTOR).toContain('.tool-chip-header[aria-expanded="false"]');
		expect(EXPANDING_DISCLOSURE_SELECTOR).toContain(".tool-chip-preview");
		expect(EXPANDING_DISCLOSURE_SELECTOR).toContain(".thinking:not([open]) > summary");
		expect(EXPANDING_DISCLOSURE_SELECTOR).not.toContain('aria-expanded="true"');
	});
});

function renderWithDisclosures(
	child: ReturnType<typeof createElement>,
	initial?: readonly (readonly [string, boolean])[],
) {
	return renderToStaticMarkup(createElement(ToolDisclosures, { initial, children: child }));
}

describe("sticky disclosure markup", () => {
	it("omits sticky attributes and collapse hint while collapsed", () => {
		const calls = [call("a"), call("b")];
		const tools = { a: run("a"), b: run("b") };
		const groupHtml = renderWithDisclosures(createElement(ToolBlocks, { calls, tools }));
		expect(groupHtml).toContain('aria-expanded="false"');
		expect(groupHtml).not.toContain("data-sticky");
		expect(groupHtml).not.toContain("tool-collapse-hint");

		const singleHtml = renderWithDisclosures(
			createElement(ToolBlocks, { calls: [call("solo")], tools: { solo: run("solo") } }),
		);
		expect(singleHtml).toContain('aria-expanded="false"');
		expect(singleHtml).not.toContain("data-sticky");
		expect(singleHtml).not.toContain("tool-collapse-hint");
	});

	it("marks only the expanded top-level group header as sticky, never nested expanded chips", () => {
		const calls = [call("a"), call("b")];
		const tools = { a: run("a"), b: run("b") };
		const html = renderWithDisclosures(createElement(ToolBlocks, { calls, tools }), [
			["group:a", true],
			["call:a", true],
			["call:b", true],
		]);
		expect(html.match(/data-sticky="true"/g)).toHaveLength(1);
		expect(html).toContain('class="tool-chip-header" aria-expanded="true" data-sticky="true"');
		expect(html).toContain('class="tool-group-items"');
		expect(html).not.toContain("tool-collapse-hint");
	});

	it("marks an expanded standalone tool chip header as sticky", () => {
		const html = renderWithDisclosures(
			createElement(ToolBlocks, { calls: [call("solo")], tools: { solo: run("solo") } }),
			[["call:solo", true]],
		);
		expect(html.match(/data-sticky="true"/g)).toHaveLength(1);
		expect(html).toContain('class="tool-chip-header" aria-expanded="true" data-sticky="true"');
	});
});

describe.each(["pi", "opencode", "codex"])("%s sticky tool group header", (kernel) => {
	const toolName = kernel === "opencode" ? "shell" : "bash";
	const args = kernel === "codex" ? { cwd: "/w", command: "/bin/bash -lc 'ls'" } : { command: "ls" };

	it("renders the same sticky header for live streaming events and reopened history", () => {
		// Live streaming path
		let liveTools: Record<string, ToolRun> = {};
		const send = (event: AgentEvent) => {
			liveTools = applyToolPatches(liveTools, reduceEvent(event, null).toolPatches ?? []);
		};
		for (const id of ["c1", "c2"]) {
			send({ type: "tool_execution_start", toolCallId: id, toolName, args });
			send({
				type: "tool_execution_update",
				toolCallId: id,
				toolName,
				partialResult: { content: [{ type: "text", text: "line 1\nline 2" }] },
			});
			send({
				type: "tool_execution_end",
				toolCallId: id,
				toolName,
				result: { content: [{ type: "text", text: "done" }] },
			});
		}
		const liveCalls = [
			{ id: "c1", name: toolName, type: "toolCall" as const, arguments: args },
			{ id: "c2", name: toolName, type: "toolCall" as const, arguments: args },
		];
		const liveHtml = renderWithDisclosures(createElement(ToolBlocks, { calls: liveCalls, tools: liveTools }), [
			["group:c1", true],
		]);

		// Reopened history path
		const historyTools = toolsFromMessages([
			{
				role: "toolResult",
				toolCallId: "c1",
				toolName,
				content: [{ type: "text", text: "done" }],
				isError: false,
				timestamp: 1,
			},
			{
				role: "toolResult",
				toolCallId: "c2",
				toolName,
				content: [{ type: "text", text: "done" }],
				isError: false,
				timestamp: 2,
			},
		]);
		const items: TranscriptItem[] = [
			{ id: "m1", kind: "assistant", timestamp: 1, blocks: [liveCalls[0]!] },
			{ id: "m2", kind: "assistant", timestamp: 2, blocks: [liveCalls[1]!] },
		];
		const { rows } = groupToolRows(items);
		expect(rows).toHaveLength(1);
		const historyHtml = renderWithDisclosures(
			createElement(ToolBlocks, { calls: rows[0]!.blocks!, tools: historyTools }),
			[["group:c1", true]],
		);

		for (const html of [liveHtml, historyHtml]) {
			expect(html.match(/data-sticky="true"/g)).toHaveLength(1);
			expect(html).toContain('aria-expanded="true" data-sticky="true"');
			expect(html).toContain('class="tool-group-items"');
		}
		expect(historyHtml).toBe(liveHtml);
	});
});
