import type { GitChange } from "@shared/protocol/types";

/**
 * Directory grouping for the git panel.
 *
 * A repository's changes cluster inside a few deep folders, so the flat list
 * repeated the same directory prefix on every row and long paths truncated
 * before the file name. The tree mirrors how the files panel presents the
 * workspace: collapsible directories, shortest labels last.
 */

/** One directory. `path` is repository-relative with a trailing slash, "" at the root. */
export interface GitTreeDir {
	kind: "dir";
	path: string;
	name: string;
	/** Changes in this subtree, shown beside the name so clusters are visible. */
	count: number;
	children: GitTreeNode[];
}

export interface GitTreeFile {
	kind: "file";
	/** The change's new path, which is where a rename lives now. */
	path: string;
	name: string;
	change: GitChange;
}

type GitTreeNode = GitTreeDir | GitTreeFile;

export interface GitTreeRow {
	node: GitTreeNode;
	depth: number;
}

export function buildGitTree(changes: readonly GitChange[]): GitTreeDir {
	const root: GitTreeDir = { kind: "dir", path: "", name: "", count: 0, children: [] };
	for (const change of changes) {
		const segments = change.path.split("/").filter(Boolean);
		let dir = root;
		for (const [index, name] of segments.entries()) {
			if (index === segments.length - 1) {
				dir.children.push({ kind: "file", path: change.path, name, change });
				break;
			}
			const path = segments.slice(0, index + 1).join("/") + "/";
			// Rebuilding the prefix per level keeps the lookup key canonical, so
			// "a/b" arriving via two changes always finds the same directory.
			let next = dir.children.find((child): child is GitTreeDir => child.kind === "dir" && child.path === path);
			if (!next) {
				next = { kind: "dir", path, name, count: 0, children: [] };
				dir.children.push(next);
			}
			next.count += 1;
			dir = next;
		}
	}
	sortChildren(root);
	return root;
}

/** Directories before files, both alphabetical — the files panel's order. */
function sortChildren(dir: GitTreeDir): void {
	dir.children.sort((a, b) => {
		if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
		return a.name.localeCompare(b.name);
	});
	for (const child of dir.children) {
		if (child.kind === "dir") sortChildren(child);
	}
}

/**
 * Visible rows in tree order. The `expanded` set holds open directory paths;
 * a closed directory still shows its own row, its children do not.
 */
export function flattenGitTree(root: GitTreeDir, expanded: ReadonlySet<string>): GitTreeRow[] {
	const rows: GitTreeRow[] = [];
	const walk = (dir: GitTreeDir, depth: number) => {
		for (const child of dir.children) {
			rows.push({ node: child, depth });
			if (child.kind === "dir" && expanded.has(child.path)) walk(child, depth + 1);
		}
	};
	walk(root, 0);
	return rows;
}

/** Every directory path, so a panel can treat "nothing chosen" as "all open". */
export function collectDirPaths(root: GitTreeDir): string[] {
	const paths: string[] = [];
	const walk = (dir: GitTreeDir) => {
		for (const child of dir.children) {
			if (child.kind === "dir") {
				paths.push(child.path);
				walk(child);
			}
		}
	};
	walk(root);
	return paths;
}

/**
 * The changes in the order the fully open tree lists them — what "the next
 * change" means when a diff is on screen. Sorting by path would not do: inside
 * a directory the tree puts subdirectories before files.
 */
export function orderedGitChanges(changes: readonly GitChange[]): GitChange[] {
	const ordered: GitChange[] = [];
	const walk = (dir: GitTreeDir) => {
		for (const child of dir.children) {
			if (child.kind === "dir") walk(child);
			else ordered.push(child.change);
		}
	};
	walk(buildGitTree(changes));
	return ordered;
}

/**
 * Summed line counts of a change list, for the git tab's summary line.
 *
 * A file git could not count (binary, or an untracked file too large to read)
 * contributes nothing instead of making the whole sum unknown: the summary
 * describes what is readable, and the rows without numbers say so themselves.
 */
export function changeTotals(changes: readonly GitChange[]): { additions: number; deletions: number } {
	let additions = 0;
	let deletions = 0;
	for (const change of changes) {
		additions += change.additions ?? 0;
		deletions += change.deletions ?? 0;
	}
	return { additions, deletions };
}

/**
 * Merges single-child directory chains (`a` -> `b` -> `c`) into `a/b/c`
 * without mutating the input tree. Root is never merged into its child.
 */
export function compactGitTree(root: GitTreeDir): GitTreeDir {
	const compactNode = (node: GitTreeNode): GitTreeNode => {
		if (node.kind === "file") return node;
		let current: GitTreeDir = {
			...node,
			children: node.children.map(compactNode),
		};
		while (current.children.length === 1 && current.children[0]?.kind === "dir") {
			const child = current.children[0];
			current = {
				kind: "dir",
				path: child.path,
				name: `${current.name}/${child.name}`,
				count: child.count,
				children: child.children,
			};
		}
		return current;
	};
	return {
		...root,
		children: root.children.map(compactNode),
	};
}

/** Multi-token case-insensitive filter across a change's path (and oldPath for renames). */
export function filterGitChanges(changes: readonly GitChange[], query: string): GitChange[] {
	const trimmed = query.trim().toLowerCase();
	if (!trimmed) return [...changes];
	const tokens = trimmed.split(/\s+/);
	return changes.filter((change) => {
		const haystack = change.oldPath ? `${change.oldPath}\n${change.path}`.toLowerCase() : change.path.toLowerCase();
		return tokens.every((token) => haystack.includes(token));
	});
}
