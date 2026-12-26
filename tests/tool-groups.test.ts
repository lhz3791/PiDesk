import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToolBlocks } from "../src/renderer/src/features/chat/components/ToolBlocks";
import { assistantParts } from "../src/renderer/src/features/chat/lib/assistant-content";
import { groupToolRows, progressSelector } from "../src/renderer/src/features/chat/lib/tool-groups";
import { toolsFromMessages, type ToolRun, type TranscriptItem } from "../src/renderer/src/features/chat/lib/transcript";

function call(id: string, name = "read") {
	return { id, name, type: "toolCall" as const, arguments: { path: `/${id}` } };
}

function row(id: string, extra?: Partial<TranscriptItem>): TranscriptItem {
	return { id, kind: "assistant", timestamp: 1, blocks: [call(id)], ...extra };
}

function run(id: string, status: ToolRun["status"]): ToolRun {
	return { toolCallId: id, toolName: "read", args: {}, status, output: "long result", startedAt: 1 };
}

describe("folded tool calls", () => {
	it("keeps even a single active tool and its images behind the command header", () => {
		const tools = {
			a: { ...run("a", "success"), images: [{ type: "image" as const, data: "AAAA", mimeType: "image/png" }] },
		};
		const html = renderToStaticMarkup(createElement(ToolBlocks, { calls: [call("a")], latestId: "a", tools }));
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain('read /a"');
		expect(html).toContain('class="tool-count"');
		expect(html).not.toContain(">/a</span>");
		expect(html).not.toMatch(/tool-chip-body|long result|tool-images/);
	});

	it("shows the newest running command until all calls finish", () => {
		const calls = [call("a", "shell"), call("b", "bash"), call("c", "read")];
		const tools = {
			a: { ...run("a", "running"), startedAt: 2, args: { command: "npm test" } },
			b: { ...run("b", "running"), args: { command: "git status" } },
			c: run("c", "error"),
		};
		const render = () => renderToStaticMarkup(createElement(ToolBlocks, { calls, tools }));
		const visible = () => render().replace(/<[^>]+>/g, "");
		expect(visible()).toBe("npm test");
		expect(render()).toContain('data-running="true"');
		expect(render()).toMatch(/aria-label="[^"]*2 (running|个运行中).*1 (failed|个失败)"/);
		expect(render()).not.toMatch(/tool-group-items|long result|tool-status/);
		tools.a.status = "success";
		expect(visible()).toBe("git status");
		expect(render()).toContain('data-running="true"');
		tools.b.status = "success";
		expect(visible()).toBe("已执行命令 3 次");
		expect(render()).not.toContain("data-running");
	});

	it("shows the same count with or without saved tool durations", () => {
		const result = { role: "toolResult", toolName: "bash", isError: false } as const;
		const tools = toolsFromMessages([
			{ ...result, content: [], toolCallId: "a", timestamp: 8_000, durationMs: 7_000 },
			{ ...result, content: [], toolCallId: "b", timestamp: 11_000, durationMs: 6_000 },
		]);
		const calls = [call("b"), call("a")];
		const visible = () => renderToStaticMarkup(createElement(ToolBlocks, { calls, tools })).replace(/<[^>]+>/g, "");
		expect(visible()).toBe("已执行命令 2 次");
		tools.b = run("b", "success");
		expect(visible()).toBe("已执行命令 2 次");
		delete tools.b;
		expect(visible()).toBe("2 次工具调用");
	});

	it("uses a single gray wrench for every tool and keeps the breakdown in its tooltip", () => {
		const calls = [call("a"), call("b"), call("c", "browser"), call("d", "edit")];
		const tools = {
			a: run("a", "success"),
			b: run("b", "success"),
			c: run("c", "success"),
			d: { ...run("d", "success"), details: { patch: "@@ -1 +1 @@\n-old\n+new", fileChanges: [{ path: "a" }] } },
		};
		const html = renderToStaticMarkup(createElement(ToolBlocks, { calls, tools }));
		expect(html.replace(/<[^>]+>/g, "")).toBe("已执行命令 4 次");
		expect(html).toMatch(/title="[^"]*read ×2 · browser · edit"/);
		expect(html.match(/<svg/g)).toHaveLength(1);
		expect(html).not.toMatch(/tool-file-count|tool-diffstat|data-running|data-tool-kind/);
		expect(html).toMatch(/aria-label="4 (tool calls|次工具调用)/);
	});

	it("handles a single command with late arguments and a failed result", () => {
		const calls = [call("a", "shell")];
		const tools = { a: run("a", "running") };
		const render = () => renderToStaticMarkup(createElement(ToolBlocks, { calls, tools }));
		tools.a.args = { cmd: "npm run verify" };
		expect(render().replace(/<[^>]+>/g, "")).toBe("npm run verify");
		expect(render()).toContain('data-running="true"');
		const wrench = render().match(/<svg.*?<\/svg>/)?.[0];
		tools.a.status = "error";
		expect(render().replace(/<[^>]+>/g, "")).toBe("已执行命令 1 次");
		expect(render()).not.toContain("data-running");
		expect(render().match(/<svg.*?<\/svg>/)?.[0]).toEqual(wrench);
		expect(render()).toMatch(/aria-label="[^"]*1 (failed|个失败)"/);
	});

	it("joins consecutive Pi responses across page boundaries and retains jump targets", () => {
		const list = Array.from({ length: 25 }, (_, i) => row(String(i)));
		const { rows, owner } = groupToolRows(list);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.blocks?.map((block) => block.id)).toEqual(list.map((item) => item.id));
		expect(owner.get("12")).toBe("0");
		expect(list[0]?.blocks).toHaveLength(1);
	});

	it("keeps text, errors and new prompts between separate groups", () => {
		for (const boundary of [
			{ text: "progress" },
			{ stopReason: "aborted" },
			{ errorMessage: "error" },
			{ kind: "user" as const },
		]) {
			const { rows } = groupToolRows([row("a"), row("b", boundary), row("c")]);
			expect(rows[0]?.blocks).toHaveLength(1);
			expect(rows[1]?.id).toBe("b");
		}
	});

	it("ignores blank separators, but stops at visible assistant text", () => {
		const item = row("a", {
			text: "  result",
			order: [
				{ type: "toolCall", index: 0 },
				{ type: "text", index: 1, start: 0, end: 2 },
				{ type: "toolCall", index: 2 },
				{ type: "text", index: 3, start: 2 },
			],
			blocks: [call("a"), call("b")],
		});
		expect(assistantParts(item, 2)).toEqual([
			{ type: "tools", index: 0, from: 0, to: 2 },
			{ type: "text", index: 3, value: "result" },
		]);
		expect(groupToolRows([item, row("c")]).rows).toHaveLength(2);
	});

	it("reuses the status snapshot across unrelated state changes", () => {
		const select = progressSelector([call("a"), call("b")]);
		const tools = { a: run("a", "success"), b: run("b", "running") };
		expect(select({ tools })).toBe(select({ tools }));
		expect(select({ tools: { ...tools, b: run("b", "error") } })).toMatchObject({ running: 0, failed: 1 });
	});
});
