/**
 * The transcript mounts only the newest slice of a long session; history is
 * revealed in chunks as the reader approaches the top. These assertions keep
 * the window from quietly widening back to "render everything", which is what
 * made very long sessions cost hundreds of megabytes of DOM.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { describe, expect, it, vi } from "vitest";

import { TranscriptList, TranscriptToolsContext } from "../src/renderer/src/features/chat/components/Transcript";
import { historyPages, PAGE_SIZE, TAIL_PAGES } from "../src/renderer/src/features/chat/lib/use-history-window";
import type { ToolRun, TranscriptItem } from "../src/renderer/src/features/chat/lib/transcript";
import * as previews from "../src/renderer/src/features/chat/lib/tool-preview";

function items(count: number): TranscriptItem[] {
	return Array.from({ length: count }, (_, index) => ({
		id: `u${index}`,
		kind: "user" as const,
		text: `marker-${index}`,
		timestamp: index,
	}));
}

function render(list: TranscriptItem[]): string {
	return renderToStaticMarkup(
		createElement(TranscriptList, { items: list, active: undefined, containerRef: { current: null } }),
	);
}

describe("windowed transcript list", () => {
	it("mounts only the newest slice of a long session", () => {
		const list = items(600);
		const markup = render(list);
		expect(markup).toContain(`marker-${list.length - 1}`);
		expect(markup).toContain(`marker-${list.length - PAGE_SIZE * TAIL_PAGES}`);
		expect(markup.match(/data-item-id=/g)).toHaveLength(20);
	});

	it("folds consecutive tool-only rows without loading even the active preview", () => {
		const tools: Record<string, ToolRun> = {};
		const list: TranscriptItem[] = ["old", "new"].map((id) => {
			tools[id] = {
				toolCallId: id,
				toolName: "bash",
				args: {},
				status: "success",
				output: `output-${id}`,
				startedAt: 1,
			};
			return {
				id: `message-${id}`,
				kind: "assistant",
				timestamp: 1,
				blocks: [{ type: "toolCall", id, name: "bash", arguments: { command: `cmd-${id}` } }],
			};
		});
		const preview = vi.spyOn(previews, "previewToolOutput");
		try {
			const markup = renderToStaticMarkup(
				createElement(
					TranscriptToolsContext.Provider,
					{ value: tools },
					createElement(TranscriptList, {
						items: list,
						active: { kind: "tool", id: "new" },
						containerRef: { current: null },
					}),
				),
			);
			expect(markup).toContain("bash ×2");
			expect(markup.match(/class="tool-chip-header"/g)).toHaveLength(1);
			expect(markup).not.toContain("cmd-old");
			expect(markup).not.toContain("output-old");
			expect(markup).not.toContain("output-new");
			expect(preview).not.toHaveBeenCalled();
		} finally {
			preview.mockRestore();
		}
	});

	it("folds previously visited rows back into measured placeholders", () => {
		const sizes = new Map([
			[0, 3100],
			[1, 0],
		]);
		const pages = historyPages(605, -1, sizes);
		expect(pages[0]?.height).toBe(3100);
		expect(pages[1]?.height).toBeUndefined();
		expect(pages.filter((page) => !page.height)).toHaveLength(3);
		expect(pages.at(-1)?.start).toBe(600);
		expect(historyPages(605, 2, sizes)[0]?.height).toBeUndefined();
	});

	it("reveals a chunk above the item a jump points at", () => {
		// A window that starts exactly at the target would put it on the first line of
		// the content, where it cannot be centred and the jump reads as "it went to the
		// beginning". The reveal therefore carries one chunk of context above it.
		const list = items(600);
		const focusId = "u100";
		const markup = renderToStaticMarkup(
			createElement(TranscriptList, {
				items: list,
				active: undefined,
				containerRef: { current: null },
				focus: { id: focusId, nonce: 1 },
			}),
		);
		expect(markup).toContain("marker-100");
		expect(markup).toContain(`marker-${100 - PAGE_SIZE}`);
		expect(markup).not.toContain(`marker-${100 - PAGE_SIZE - 1}`);
		expect(markup).not.toContain("marker-350");
		expect(markup.match(/data-item-id=/g)).toHaveLength(40);
	});

	it("renders a short session whole, without a placeholder", () => {
		const markup = render(items(20));
		expect(markup).toContain("marker-0");
		expect(markup).not.toContain("data-folded");
	});
});
