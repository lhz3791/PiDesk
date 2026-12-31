/**
 * The git panel's directory tree.
 *
 * Pure grouping logic: changes in, nested collapsible tree out. The panel's
 * rendering is covered elsewhere; here the pin is the structure — directory
 * order, subtree counts, and what collapsing hides.
 */
import { describe, expect, it } from "vitest";

import type { GitChange } from "../src/shared/protocol/types";
import {
	buildGitTree,
	changeTotals,
	collectDirPaths,
	compactGitTree,
	filterGitChanges,
	flattenGitTree,
	orderedGitChanges,
} from "../src/renderer/src/features/workspace/lib/git-tree";
import { nextTreeWindow, TREE_BUFFER } from "../src/renderer/src/features/workspace/lib/tree-window";

const change = (path: string, over: Partial<GitChange> = {}): GitChange => ({
	path,
	staged: false,
	unstaged: true,
	status: "modified",
	...over,
});

describe("nextTreeWindow", () => {
	const stride = 30;
	const viewport = 300;
	const settled = (start: number) => ({
		start,
		count: Math.ceil(viewport / stride) + TREE_BUFFER * 2,
		stride,
	});

	it("restores the first rows when scrolling back to the top", () => {
		// A tree that scrolled down a little, nudged up a few rows, then returned
		// to the top used to keep its old start because the old-start tolerance
		// swallowed the final difference, leaving the leading rows unmounted
		// under an empty padding block.
		const scrolled = nextTreeWindow(settled(0), 100, stride, viewport, 22 * stride);
		const nudged = nextTreeWindow(scrolled, 100, stride, viewport, 16 * stride);
		const back = nextTreeWindow(nudged, 100, stride, viewport, 0);
		expect(back.start).toBe(0);
	});

	it("always recenters a stale window at the top edge", () => {
		const stale = { start: 4, count: 34, stride };
		expect(nextTreeWindow(stale, 100, stride, viewport, 0).start).toBe(0);
	});

	it("recenters once the visible rows escape the mounted window", () => {
		const initial = settled(0);
		const beyond = (initial.count + 1) * stride;
		const next = nextTreeWindow(initial, 500, stride, viewport, beyond);
		expect(next.start).toBeGreaterThan(0);
	});

	it("keeps the window while the visible slice remains covered", () => {
		const initial = settled(0);
		expect(nextTreeWindow(initial, 500, stride, viewport, stride)).toBe(initial);
	});

	it("clamps the start near the end of a long tree", () => {
		const next = nextTreeWindow(settled(0), 100, stride, viewport, 100 * stride);
		expect(next.start).toBe(100 - next.count);
	});
});

describe("buildGitTree", () => {
	it("groups changes into nested directories", () => {
		const root = buildGitTree([change("web/src/app.ts"), change("web/src/lib/util.ts"), change("README.md")]);

		expect(root.children.map((child) => child.kind)).toEqual(["dir", "file"]);
		const web = root.children[0];
		expect(web.kind === "dir" && web.path).toBe("web/");
		// Inside web/: the src directory first (dirs before files), and inside
		// src/: its own lib directory before the app.ts file.
		expect(web.kind === "dir" && web.children.map((child) => child.name)).toEqual(["src"]);
		const src = web.kind === "dir" ? web.children[0] : null;
		expect(src?.kind === "dir" && src.children.map((child) => child.name)).toEqual(["lib", "app.ts"]);
	});

	it("sorts directories before files, each alphabetically", () => {
		const root = buildGitTree([change("zeta.ts"), change("alpha/b.ts"), change("beta/a.ts"), change("alpha/a.ts")]);

		expect(root.children.map((child) => child.name)).toEqual(["alpha", "beta", "zeta.ts"]);
	});

	it("counts the changes under every directory", () => {
		const root = buildGitTree([change("a/b/c/one.ts"), change("a/b/two.ts"), change("a/three.ts")]);

		const a = root.children[0];
		const b = a.kind === "dir" ? a.children[0] : null;
		expect(a.kind === "dir" && a.count).toBe(3);
		expect(b?.kind === "dir" && b.count).toBe(2);
	});

	it("locates a rename by its new path", () => {
		const root = buildGitTree([change("new/place/renamed.ts", { status: "renamed", oldPath: "old/renamed.ts" })]);

		// Every directory level is a path of its own, ancestors included.
		expect(collectDirPaths(root)).toEqual(["new/", "new/place/"]);
	});

	it("accepts an empty change list", () => {
		const root = buildGitTree([]);
		expect(root.children).toEqual([]);
		expect(flattenGitTree(root, new Set())).toEqual([]);
	});
});

describe("flattenGitTree", () => {
	const root = buildGitTree([change("src/lib/a.ts"), change("src/lib/deep/b.ts"), change("src/main.ts")]);
	const allOpen = new Set(collectDirPaths(root));
	it("flattens fully expanded trees with depths", () => {
		const rows = flattenGitTree(root, allOpen);
		expect(rows.map(({ node, depth }) => `${depth}:${node.name}`)).toEqual([
			"0:src",
			"1:lib",
			"2:deep",
			"3:b.ts",
			"2:a.ts",
			"1:main.ts",
		]);
	});

	it("keeps a collapsed directory's row but hides its children", () => {
		// Collapsing src/ collapses only the lib/ branch below it: src's own row
		// stays, main.ts under src stays visible, but lib and deeper do not.
		const rows = flattenGitTree(root, new Set(["src/"]));
		expect(rows.map(({ node, depth }) => `${depth}:${node.kind}:${node.name}`)).toEqual([
			"0:dir:src",
			"1:dir:lib",
			"1:file:main.ts",
		]);
	});

	it("collects every directory path for the all-open default", () => {
		expect(collectDirPaths(root)).toEqual(["src/", "src/lib/", "src/lib/deep/"]);
	});
});

describe("orderedGitChanges", () => {
	it("follows the fully open tree, not the plain path order", () => {
		const ordered = orderedGitChanges([change("zeta.ts"), change("alpha/b.ts"), change("alpha/a.ts")]);

		// Directories come before files at every level, which path sorting alone
		// would only get right by accident.
		expect(ordered.map((entry) => entry.path)).toEqual(["alpha/a.ts", "alpha/b.ts", "zeta.ts"]);
	});

	it("keeps a directory's files after its subdirectories, as the panel shows them", () => {
		const ordered = orderedGitChanges([change("src/main.ts"), change("src/lib/deep/b.ts"), change("README.md")]);

		expect(ordered.map((entry) => entry.path)).toEqual(["src/lib/deep/b.ts", "src/main.ts", "README.md"]);
	});
});

describe("changeTotals", () => {
	it("adds up the readable counts and shrugs off the files without any", () => {
		const totals = changeTotals([
			change("a.ts", { additions: 12, deletions: 3 }),
			change("new.ts", { status: "untracked", additions: 7, deletions: 0 }),
			// Binary and unreadable files have no count; they must not make the
			// whole summary unknown.
			change("blob.bin"),
		]);

		expect(totals).toEqual({ additions: 19, deletions: 3 });
	});

	it("answers zero for an empty tree", () => {
		expect(changeTotals([])).toEqual({ additions: 0, deletions: 0 });
	});
});

describe("compactGitTree", () => {
	it("collapses single-child directory chains without mutating the input", () => {
		const raw = buildGitTree([change("src/renderer/features/a.ts"), change("src/renderer/features/b.ts")]);
		const compacted = compactGitTree(raw);

		const top = compacted.children[0];
		expect(top?.kind).toBe("dir");
		if (top?.kind === "dir") {
			expect(top.name).toBe("src/renderer/features");
			expect(top.path).toBe("src/renderer/features/");
			expect(top.count).toBe(2);
			expect(top.children.map((c) => c.name)).toEqual(["a.ts", "b.ts"]);
		}
		// Original tree stays untouched.
		expect(raw.children[0]?.name).toBe("src");
	});

	it("keeps multi-child branches separate and leaves root files untouched", () => {
		const raw = buildGitTree([change("src/a/one.ts"), change("src/b/nested/two.ts"), change("README.md")]);
		const compacted = compactGitTree(raw);

		expect(compacted.children.map((c) => c.name)).toEqual(["src", "README.md"]);
		const src = compacted.children[0];
		if (src?.kind === "dir") {
			expect(src.children.map((c) => c.name)).toEqual(["a", "b/nested"]);
		}
	});
});

describe("filterGitChanges", () => {
	const items = [
		change("src/features/workspace/GitPanel.tsx"),
		change("src/renderer/styles.css"),
		change("new/name.ts", { status: "renamed", oldPath: "legacy/old-file.ts" }),
	];

	it("filters case-insensitively with multiple tokens and matches rename oldPath", () => {
		expect(filterGitChanges(items, "")).toEqual(items);
		expect(filterGitChanges(items, "workspace gitpanel").map((c) => c.path)).toEqual([
			"src/features/workspace/GitPanel.tsx",
		]);
		expect(filterGitChanges(items, "legacy").map((c) => c.path)).toEqual(["new/name.ts"]);
		expect(filterGitChanges(items, "missing")).toEqual([]);
	});
});
