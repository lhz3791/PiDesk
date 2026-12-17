/**
 * The transcript's find bar.
 *
 * The search folds an item's readable fields (message text, thinking, tool
 * arguments and output) into a per-item match count, and the find bar walks
 * those matches with the transcript's own jump mechanism. These cases pin the
 * counting, the occurrence-to-item mapping and the bar's markup.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SearchBarView } from "../src/renderer/src/features/chat/components/SearchBar";
import { matchAt, searchTranscript } from "../src/renderer/src/features/chat/model";
import type { TranscriptItem } from "../src/renderer/src/features/chat/lib/transcript";

function item(id: string, kind: TranscriptItem["kind"], fields: Partial<TranscriptItem>): TranscriptItem {
	return { id, kind, timestamp: 0, ...fields };
}

describe("searchTranscript", () => {
	it("matches message text case-insensitively, in transcript order", () => {
		const items = [
			item("user-1", "user", { text: "Ship the widget first" }),
			item("assistant-1", "assistant", { text: "The WIDGET is not ready" }),
			item("assistant-2", "assistant", { text: "Unrelated words" }),
		];

		const search = searchTranscript(items, "widget");
		expect(search.items.map((match) => match.itemId)).toEqual(["user-1", "assistant-1"]);
		expect(search.total).toBe(2);
	});

	it("counts every occurrence inside one item", () => {
		const items = [item("assistant-1", "assistant", { text: "boom; boom; BOOM." })];

		expect(searchTranscript(items, "boom")).toEqual({ items: [{ itemId: "assistant-1", count: 3 }], total: 3 });
	});

	it("searches thinking and tool calls too", () => {
		const items = [
			item("assistant-1", "assistant", { thinking: "maybe the port is taken" }),
			item("tool-1", "tool", {
				tool: {
					toolCallId: "call-1",
					toolName: "read",
					args: { path: "/etc/hosts" },
					status: "success",
					output: "127.0.0.1 localhost",
					startedAt: 0,
				},
			}),
		];

		expect(searchTranscript(items, "port").items.map((match) => match.itemId)).toEqual(["assistant-1"]);
		expect(searchTranscript(items, "localhost").total).toBe(1);
		expect(searchTranscript(items, "etc/hosts").total).toBe(1);
	});

	it("ignores an empty or whitespace-only query", () => {
		const items = [item("user-1", "user", { text: "anything" })];

		expect(searchTranscript(items, "")).toEqual({ items: [], total: 0 });
		expect(searchTranscript(items, "   ")).toEqual({ items: [], total: 0 });
	});
});

describe("matchAt", () => {
	const search = searchTranscript(
		[
			item("a", "assistant", { text: "hit hit" }),
			item("b", "user", { text: "miss" }),
			item("c", "assistant", { text: "hit" }),
		],
		"hit",
	);

	it("maps occurrence indexes to the item and the occurrence inside it", () => {
		// The local index is what the DOM highlight marks as the active match,
		// so occurrences inside one item must step within it, not restart.
		expect(matchAt(search, 0)).toEqual({ itemId: "a", localIndex: 0 });
		expect(matchAt(search, 1)).toEqual({ itemId: "a", localIndex: 1 });
		expect(matchAt(search, 2)).toEqual({ itemId: "c", localIndex: 0 });
	});

	it("is undefined past the end", () => {
		expect(matchAt(search, 3)).toBeUndefined();
	});
});

describe("SearchBarView", () => {
	const props = {
		query: "widget",
		total: 4,
		index: 1,
		onQueryChange: () => {},
		onPrevious: () => {},
		onNext: () => {},
		onClose: () => {},
	};

	it("renders the query, the counter and the navigation buttons", () => {
		const html = renderToStaticMarkup(createElement(SearchBarView, props));
		expect(html).toContain('value="widget"');
		expect(html).toContain("2 / 4");
		expect(html).toContain('aria-label="上一个匹配"');
		expect(html).toContain('aria-label="下一个匹配"');
		expect(html).toContain('aria-label="关闭查找"');
	});

	it("says there are no matches while a query finds none", () => {
		const html = renderToStaticMarkup(createElement(SearchBarView, { ...props, total: 0 }));
		expect(html).toContain("无匹配");
	});

	it("renders an empty counter while nothing has been typed", () => {
		const html = renderToStaticMarkup(createElement(SearchBarView, { ...props, query: "", total: 0 }));
		// The counter span stays for layout, but reads empty.
		expect(html).not.toContain("无匹配");
		expect(html).not.toContain(" / ");
	});
});
