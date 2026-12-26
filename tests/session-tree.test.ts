/**
 * The session history outline.
 *
 * pi stores the session as an append-only tree, so the builder decides the branch
 * shape, the active path, the leaf marker and which tool calls fold into a turn;
 * the dialog only draws rows. The fixtures below are the entry shapes a session
 * file (and pi's `get_entries` RPC) actually carry.
 */
import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
	buildSessionTree,
	collapsePreview,
	leafOfEntries,
	parseSessionTreeEntries,
	type SessionTreeEntry,
	type SessionTreeRow,
} from "../src/shared/domain/session-tree";
import { HistoryRowView } from "../src/renderer/src/features/history";

const at = (minute: number): string => new Date(Date.UTC(2024, 4, 1, 12, minute)).toISOString();

function user(id: string, parentId: string | null, text: string, minute = 0): SessionTreeEntry {
	return {
		id,
		parentId,
		type: "message",
		timestamp: at(minute),
		message: { role: "user", content: text },
	};
}

function assistant(
	id: string,
	parentId: string | null,
	content: unknown[],
	minute = 0,
	extra: { stopReason?: string; errorMessage?: string } = {},
): SessionTreeEntry {
	return {
		id,
		parentId,
		type: "message",
		timestamp: at(minute),
		message: { role: "assistant", content, ...extra },
	};
}

const text = (value: string): unknown => ({ type: "text", text: value });

describe("buildSessionTree", () => {
	it("flattens the conversation depth first, oldest branch first", () => {
		const entries = [
			user("u1", null, "start"),
			assistant("a1", "u1", [text("ok")]),
			user("u2", "a1", "branch A"),
			assistant("a2", "u2", [text("A done")]),
			user("u3", "a1", "branch B"),
			assistant("a3", "u3", [text("B done")]),
		];

		const tree = buildSessionTree(entries, "a3");

		expect(tree.rows.map((row) => row.id)).toEqual(["u1", "a1", "u2", "a2", "u3", "a3"]);
		// A chain stays on the trunk; only the second branch opens a lane, and its
		// descendants keep it, so a long conversation never steps to the right.
		expect(tree.rows.map((row) => [row.id, row.lane])).toEqual([
			["u1", 0],
			["a1", 0],
			["u2", 0],
			["a2", 0],
			["u3", 1],
			["a3", 1],
		]);
		// Each lane is drawn as one run, so its rail ends with the branch instead of
		// running on into the next lane.
		expect(tree.rows.map((row) => [row.id, row.laneTop, row.laneBottom])).toEqual([
			["u1", false, true],
			["a1", true, true],
			["u2", true, true],
			["a2", true, false],
			["u3", false, true],
			["a3", true, false],
		]);
		// The fork point is the one node with two children.
		expect(tree.rows.find((row) => row.id === "a1")?.children).toBe(2);
		expect(tree.rows.filter((row) => row.active).map((row) => row.id)).toEqual(["u1", "a1", "u3", "a3"]);
		expect(tree.leafId).toBe("a3");
	});

	it("keeps a linear conversation on one lane", () => {
		const entries: SessionTreeEntry[] = [];
		for (let index = 0; index < 12; index += 1) {
			const parent = index === 0 ? null : `a${index - 1}`;
			entries.push(user(`u${index}`, parent, `question ${index}`, index * 2));
			entries.push(assistant(`a${index}`, `u${index}`, [text(`answer ${index}`)], index * 2 + 1));
		}

		const tree = buildSessionTree(entries, "a11");
		expect(tree.rows).toHaveLength(24);
		expect(tree.rows.every((row) => row.lane === 0)).toBe(true);
	});

	it("keeps branch summaries and compaction checkpoints as rows", () => {
		const entries: SessionTreeEntry[] = [
			user("u1", null, "long task"),
			{
				id: "c1",
				parentId: "u1",
				type: "compaction",
				timestamp: at(1),
				summary: "The user asked for a long task.",
			},
			{
				id: "b1",
				parentId: "c1",
				type: "branch_summary",
				timestamp: at(2),
				summary: "The other approach was rejected.",
			},
			user("u2", "b1", "continue", 3),
		];

		const tree = buildSessionTree(entries, "u2");
		expect(tree.rows.map((row) => row.kind)).toEqual(["user", "compaction", "branch", "user"]);
		expect(tree.rows[1]?.preview).toBe("The user asked for a long task.");
		expect(tree.rows[2]?.preview).toBe("The other approach was rejected.");
	});

	it("splices bookkeeping entries out and re-parents their children", () => {
		const entries: SessionTreeEntry[] = [
			user("u1", null, "first"),
			// System entries carry the prompt; usage and model changes are bookkeeping.
			{ id: "s1", parentId: "u1", type: "message", message: { role: "system", content: "prompt" } },
			{ id: "x1", parentId: "s1", type: "usage", timestamp: at(1) },
			{ id: "m1", parentId: "x1", type: "model_change", timestamp: at(2) },
			assistant("a1", "m1", [text("second")], 3),
			// A label is a real tree entry, but it belongs on its target, not in a row.
			{ id: "l1", parentId: "a1", type: "label", targetId: "u1", label: "checkpoint" },
		];

		const tree = buildSessionTree(entries, "l1");

		expect(tree.rows.map((row) => row.id)).toEqual(["u1", "a1"]);
		expect(tree.rows[0]?.label).toBe("checkpoint");
		// The file ends on the label entry; the marker belongs to its parent.
		expect(tree.leafId).toBe("a1");
	});

	it("drops assistant turns that only called tools unless they are the leaf", () => {
		const call = { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/a.ts" } };
		const entries: SessionTreeEntry[] = [user("u1", null, "read it"), assistant("a1", "u1", [call], 1)];

		// Mid-run the tool call is implied by the rows that follow it.
		const later = buildSessionTree([...entries, user("u2", "a1", "thanks", 2)], "u2");
		expect(later.rows.map((row) => row.id)).toEqual(["u1", "u2"]);
		// The leaf keeps its row, so the current position stays visible.
		expect(buildSessionTree(entries, "a1").rows.map((row) => row.id)).toEqual(["u1", "a1"]);
	});

	it("keeps failed and aborted assistant turns even without text", () => {
		const entries: SessionTreeEntry[] = [
			user("u1", null, "go"),
			assistant("a1", "u1", [], 1, { stopReason: "error", errorMessage: "529 overloaded" }),
			user("u2", "a1", "retry", 2),
		];

		const tree = buildSessionTree(entries, "u2");
		expect(tree.rows.map((row) => row.id)).toEqual(["u1", "a1", "u2"]);
		expect(tree.rows[1]?.preview).toBe("529 overloaded");
	});

	it("folds a turn's tool calls into the message that made them", () => {
		const entries: SessionTreeEntry[] = [
			user("u1", null, "read it"),
			assistant(
				"a1",
				"u1",
				[text("reading"), { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/a.ts", limit: 20 } }],
				1,
			),
			{
				id: "t1",
				parentId: "a1",
				type: "message",
				timestamp: at(2),
				message: {
					role: "toolResult",
					toolCallId: "call-1",
					toolName: "read",
					content: [text("file contents")],
				},
			},
			{
				id: "s1",
				parentId: "t1",
				type: "message",
				timestamp: at(3),
				message: { role: "bashExecution", command: "npm  test\nnpm run verify" },
			},
			user("u2", "s1", "next", 4),
		];

		const tree = buildSessionTree(entries, "u2");

		// Tools are activity, not turns: the outline is the conversation only, and
		// the tool results keep their place in the chain (u2 follows a1).
		expect(tree.rows.map((row) => row.id)).toEqual(["u1", "a1", "u2"]);
		const turn = tree.rows.find((row) => row.id === "a1");
		expect(turn?.stepsTotal).toBe(2);
		expect(turn?.steps.map((step) => [step.kind, step.name, step.preview])).toEqual([
			["tool", "read", "src/a.ts"],
			["bash", undefined, "npm test npm run verify"],
		]);
		expect(tree.rows.find((row) => row.id === "u2")?.lane).toBe(0);
	});

	it("hands a call whose assistant row is hidden to the turn that owns it", () => {
		const entries: SessionTreeEntry[] = [
			user("u1", null, "list it"),
			assistant("a1", "u1", [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } }], 1),
			{
				id: "t1",
				parentId: "a1",
				type: "message",
				message: { role: "toolResult", toolCallId: "call-1", content: [text("a.ts b.ts")] },
			},
			user("u2", "t1", "thanks", 2),
		];

		const tree = buildSessionTree(entries, "u2");
		expect(tree.rows.map((row) => row.id)).toEqual(["u1", "u2"]);
		expect(tree.rows[0]?.steps.map((step) => step.name)).toEqual(["bash"]);
	});

	it("attributes a command run before the first prompt to the turn it fed", () => {
		const entries: SessionTreeEntry[] = [
			{
				id: "s1",
				parentId: null,
				type: "message",
				message: { role: "bashExecution", command: "git status" },
			},
			user("u1", "s1", "continue", 1),
		];

		const tree = buildSessionTree(entries, "u1");
		expect(tree.rows.map((row) => row.id)).toEqual(["u1"]);
		expect(tree.rows[0]?.steps.map((step) => [step.kind, step.preview])).toEqual([["bash", "git status"]]);
	});

	it("shows an extension's context message but no custom-state rows", () => {
		const entries: SessionTreeEntry[] = [
			user("u1", null, "go"),
			{ id: "c1", parentId: "u1", type: "custom", customType: "todo" },
			{
				id: "m1",
				parentId: "c1",
				type: "custom_message",
				customType: "todo",
				content: "Remember the checklist",
			},
			assistant("a1", "m1", [text("done")], 1),
		];

		const tree = buildSessionTree(entries, "a1");
		expect(tree.rows.map((row) => row.kind)).toEqual(["user", "custom", "assistant"]);
		expect(tree.rows[1]?.detail).toBe("todo");
		expect(tree.rows[1]?.preview).toBe("Remember the checklist");
	});

	it("never offers a projected display position as a native branch point", () => {
		const tree = buildSessionTree(
			[{ ...user("msg-1", null, "temporary"), forkable: false }, user("turn_1", "msg-1", "bound")],
			"turn_1",
		);
		expect(tree.rows.map((row) => row.forkable)).toEqual([false, true]);
	});

	it("offers a fork only for user messages", () => {
		const entries = [
			user("u1", null, "start"),
			assistant("a1", "u1", [text("ok")]),
			{ id: "c1", parentId: "a1", type: "compaction", summary: "summed up" },
			user("u2", "c1", "again", 1),
		];

		const tree = buildSessionTree(entries, "u2");
		expect(tree.rows.map((row) => [row.kind, row.forkable])).toEqual([
			["user", true],
			["assistant", false],
			["compaction", false],
			["user", true],
		]);
	});

	it("treats an entry with a missing parent as its own root", () => {
		const tree = buildSessionTree([user("u1", null, "a"), user("u2", "gone", "b")], "u2");
		// Two roots cannot share a rail, so the second one gets its own lane.
		expect(tree.rows.map((row) => [row.id, row.lane])).toEqual([
			["u1", 0],
			["u2", 1],
		]);
		expect(tree.leafId).toBe("u2");
	});

	it("collapses a preview to one bounded line", () => {
		expect(collapsePreview("  one\n\ttwo  ")).toBe("one two");
		const long = collapsePreview("x".repeat(400));
		expect(long).toHaveLength(160);
		expect(long.endsWith("…")).toBe(true);
	});

	it("falls back to no leaf and no rows for an empty session", () => {
		expect(buildSessionTree([], null)).toEqual({ rows: [], leafId: null });
		expect(leafOfEntries([])).toBeNull();
	});
});

describe("parseSessionTreeEntries", () => {
	it("keeps valid entries in file order and skips a partial line", () => {
		const content = [
			JSON.stringify({ type: "session", version: 3, id: "header" }),
			JSON.stringify(user("u1", null, "hello")),
			'{"id":"cut","parentId":"u1","type":"mess',
			JSON.stringify({ noId: true, type: "message" }),
			JSON.stringify(assistant("a1", "u1", [text("hi")])),
		].join("\n");

		const entries = parseSessionTreeEntries(content);
		expect(entries.map((entry) => entry.id)).toEqual(["u1", "a1"]);
		expect(leafOfEntries(entries)).toBe("a1");
	});
});

describe("the history row", () => {
	// Server rendering reads the store's initial state, so these strings are the
	// default Chinese ones; the keys themselves are checked by the type system.
	const row: SessionTreeRow = {
		id: "u2",
		lane: 2,
		laneTop: false,
		laneBottom: false,
		kind: "user",
		preview: "run the tests",
		active: true,
		forkable: true,
		children: 1,
		steps: [],
		stepsTotal: 0,
	};

	it("draws the preview, the fork lane and the active marker", () => {
		const html = renderToStaticMarkup(createElement(HistoryRowView, { row, current: false }));
		expect(html).toContain("run the tests");
		expect(html).toContain('data-active="true"');
		// A lane is one indent step right of the trunk, and the rail follows it.
		expect(html).toContain("padding-left:58px");
		expect(html).toContain("--lane:2");
		// The row is alone in its lane, so the rail starts and ends at its node.
		expect(html).toContain('data-lane-top="false"');
		expect(html).toContain('data-lane-bottom="false"');
		expect(html).not.toContain("history-current");
		// You and Assistant are obvious from the node, so only other kinds carry a label.
		expect(html).not.toContain('class="history-kind"');
	});

	it("marks the leaf and offers the fork action only when asked to", () => {
		const onFork = vi.fn();
		const html = renderToStaticMarkup(createElement(HistoryRowView, { row, current: true, onFork }));
		expect(html).toContain("当前");
		expect(html).toContain('data-current="true"');
		// The action is a glyph, so its name lives in the accessible label.
		expect(html).toContain('class="history-fork"');
		expect(html).toContain('aria-label="从这条提问另开一个新会话"');

		const readOnly = renderToStaticMarkup(
			createElement(HistoryRowView, { row: { ...row, kind: "assistant", forkable: false }, current: false }),
		);
		// No reserved column either: a row without the action keeps its timestamp at the
		// row's right edge instead of leaving an empty slot where the glyph would be.
		expect(readOnly).not.toContain("history-fork");
	});

	it("makes only a row the transcript can reach a jump target", () => {
		const plain = renderToStaticMarkup(createElement(HistoryRowView, { row, current: false }));
		expect(plain).not.toContain('data-jumpable="true"');
		expect(plain).not.toContain('role="button"');

		const jumpable = renderToStaticMarkup(createElement(HistoryRowView, { row, current: false, onJump: vi.fn() }));
		expect(jumpable).toContain('data-jumpable="true"');
		expect(jumpable).toContain('role="button"');
		expect(jumpable).toContain('tabindex="0"');
		// The row's text is a span inside the row, so a click on the line has to
		// bubble to the handler: gating it on `event.target === event.currentTarget`
		// left every visible pixel dead but the gaps between spans.
		const source = readFileSync("src/renderer/src/features/history/components/HistoryRow.tsx", "utf8");
		expect(source).not.toContain("event.target === event.currentTarget");
		expect(source).toContain("!selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)");
	});

	it("collapses a turn's tool calls behind a count until asked for them", () => {
		const withSteps: SessionTreeRow = {
			...row,
			kind: "assistant",
			forkable: false,
			stepsTotal: 3,
			steps: [{ id: "s1", kind: "tool", name: "read", preview: "src/main.ts" }],
		};
		const onToggleSteps = vi.fn();

		const collapsed = renderToStaticMarkup(
			createElement(HistoryRowView, { row: withSteps, current: false, expanded: false, onToggleSteps }),
		);
		expect(collapsed).toContain("3 步");
		expect(collapsed).toContain('aria-expanded="false"');
		expect(collapsed).not.toContain("src/main.ts");

		const expanded = renderToStaticMarkup(
			createElement(HistoryRowView, { row: withSteps, current: false, expanded: true, onToggleSteps }),
		);
		expect(expanded).toContain('aria-expanded="true"');
		expect(expanded).toContain("read");
		expect(expanded).toContain("src/main.ts");
		// The badge counts the full run, so a capped list still says what is missing.
		expect(expanded).toContain("另有 2 步未显示");
	});
});
