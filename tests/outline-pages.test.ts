import { describe, expect, it } from "vitest";
import { outlinePages } from "../src/renderer/src/features/history/lib/outline-pages";
import { buildSessionTree } from "../src/shared/domain/session-tree";

function outline(count: number, leaf: string | null) {
	return buildSessionTree(
		Array.from({ length: count }, (_, index) => ({
			id: String(index),
			parentId: index ? String(index - 1) : null,
			type: "message",
			message: { role: index % 2 ? "assistant" : "user", content: "hello" },
		})),
		leaf,
	);
}

describe("opening a long history outline", () => {
	it("mounts the current branch and its neighbours even far from the end", () => {
		const tree = outline(2000, "1050");
		const pages = outlinePages(tree, new Set());
		const visible = pages.filter((page) => !page.folded);
		expect(visible).toHaveLength(3);
		expect(visible[1]!.start).toBeLessThanOrEqual(1050);
		expect(visible[1]!.end).toBeGreaterThan(1050);
		expect(pages[0]!.height).toBe(12 * 34 + 12 * 30 - 4);
		expect(pages.at(-1)!.end).toBe(2000);
		const visited = outlinePages(tree, new Set([0, 24]));
		expect(visited.filter((page) => !page.folded)).toHaveLength(5);
		expect(visited[0]!.folded).toBe(false);
		expect(visited[1]!.folded).toBe(false);
	});
	it("keeps the start visible when there is no current row", () => {
		expect(outlinePages(outline(0, null), new Set())).toEqual([]);
		const pages = outlinePages(outline(100, null), new Set());
		expect(pages[0]!.folded).toBe(false);
		expect(pages.at(-1)!.folded).toBe(true);
		expect(outlinePages(outline(100, null), new Set(), false).every((page) => !page.folded)).toBe(true);
	});
});
