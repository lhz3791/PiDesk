import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RenderCache } from "../src/renderer/src/shared/lib/render-cache";
import { Markdown } from "../src/renderer/src/features/chat/components/Markdown";
import {
	applyToolPatches,
	itemsFromMessages,
	reduceEvent,
	toolsFromMessages,
} from "../src/renderer/src/features/chat/lib/transcript";
import { decodeHistoryContent } from "../src/renderer/src/features/chat/lib/use-history-content";
import { snapshotCost } from "../src/renderer/src/features/chat/lib/snapshot-cost";
import { emptyPaneView, foldPaneEvent } from "../src/renderer/src/features/split/model";

describe("history content", () => {
	it("keeps prompt text searchable and associates unloaded results with the right message", () => {
		const items = itemsFromMessages([
			{ role: "user", timestamp: 1, content: [{ type: "text", text: "问题" }], displayKey: "user-image" },
		]);
		expect(items[0]).toMatchObject({ text: "问题", displayKey: "user-image", images: [] });
		const tools = toolsFromMessages([
			{
				role: "toolResult",
				toolName: "read",
				toolCallId: "a",
				isError: false,
				timestamp: 5,
				content: [],
				displayKey: "result",
			},
		]);
		expect(tools.a).toMatchObject({ displayKey: "result", output: "", status: "success" });
	});
	it("releases optimistic image data when a live echo supplies a native handle", () => {
		const view = emptyPaneView();
		view.items = itemsFromMessages([
			{ role: "user", timestamp: 1, content: [{ type: "image", mimeType: "image/png", data: "abc" }] },
		]);
		view.items[0]!.streaming = true;
		const next = foldPaneEvent(view, {
			type: "message_end",
			message: { role: "user", timestamp: 2, content: [], displayKey: "image" },
		});
		expect(next.items).toHaveLength(1);
		expect(next.items[0]).toMatchObject({ displayKey: "image", streaming: false });
		expect(next.items[0]?.images).toBeUndefined();
	});
	it("charges retained unified patches against the snapshot budget", () => {
		const tools = applyToolPatches({}, [{ toolCallId: "edit", details: { patch: "x".repeat(4096) } }]);
		expect(snapshotCost({ items: [], tools })).toBeGreaterThanOrEqual(8192);
	});
	it("restores supported images and clamps display text after the deferred read", () => {
		const image = { type: "image", mimeType: "image/png", data: "abc" };
		const data = new TextEncoder().encode(JSON.stringify([{ type: "text", text: "长".repeat(40000) }, image]));
		const result = decodeHistoryContent(data.buffer);
		expect(result.output).toBe("长".repeat(20000) + "\n… truncated in view");
		expect(result.images).toEqual([image]);
		expect(() => decodeHistoryContent("path/to/a/file")).toThrow();
	});
	it("retains the run identity for repeated snapshots and lets final inline content replace a handle", () => {
		const update = { toolCallId: "x", output: "log", images: [] };
		const prior = applyToolPatches({}, [update]);
		expect(applyToolPatches(prior, [update])).toBe(prior);
		const end = reduceEvent(
			{
				type: "tool_execution_end",
				toolCallId: "x",
				toolName: "bash",
				isError: false,
				result: { displayKey: "key", content: [] },
			},
			null,
		);
		const final = applyToolPatches(prior, end.toolPatches!);
		expect(final.x).toMatchObject({ displayKey: "key", status: "success" });
		expect(applyToolPatches(final, [update]).x?.displayKey).toBeUndefined();
	});
});

describe("bounded render caches", () => {
	it("evicts least recent entries by both count and estimated size and bypasses huge values", () => {
		const cache = new RenderCache<string>(3, 100);
		cache.put("a", "1", 30);
		cache.put("b", "2", 30);
		cache.put("c", "3", 30);
		expect(cache.get("a")).toBe("1");
		cache.put("d", "4", 45);
		expect(cache.get("a")).toBe("1");
		expect(cache.get("b")).toBeUndefined();
		expect(cache.get("c")).toBeUndefined();
		cache.put("e", "5", 10);
		cache.put("f", "6", 10);
		cache.put("big", "7", 51);
		expect(cache.get("d")).toBeUndefined();
		expect(cache.get("big")).toBeUndefined();
	});
	it("preserves GFM, escaping and highlighting across remounts", () => {
		const text = "|foo|bar|\n|---|---|\n|x|y|\n\n```js\nconst x = '<script>';\n```\n\n[bad](javascript:alert(1))";
		const render = () => renderToStaticMarkup(createElement(Markdown, { text }));
		const first = render();
		expect(render()).toBe(first);
		expect(first).toContain("<table>");
		expect(first).toContain("hljs-keyword");
		expect(first).not.toContain("<script>");
		expect(first).not.toContain("javascript:alert");
	});
});
