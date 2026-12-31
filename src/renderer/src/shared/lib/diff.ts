/**
 * Unified diff parsing for the git file comparison view.
 *
 * The main process hands over `git diff` output verbatim; this turns it into
 * classified lines so the view can colour additions, deletions and hunk
 * headers without re-deriving git's line grammar in a component.
 */

import type { GitChangeStatus } from "@shared/protocol/types";

export type DiffLineKind = "add" | "del" | "context" | "hunk" | "meta";

export interface DiffLine {
	kind: DiffLineKind;
	/** Line text without the leading sign; empty lines stay empty. */
	text: string;
	/** 1-based line number on the old side; absent for additions and outside hunks. */
	oldLine?: number;
	/** 1-based line number on the new side; absent for deletions and outside hunks. */
	newLine?: number;
}

interface ParsedDiff {
	lines: DiffLine[];
	additions: number;
	deletions: number;
	/** git found no textual diff ("Binary files … differ"). */
	binary: boolean;
}

/** One hunk header's ranges, as `@@ -oldStart,oldCount +newStart,newCount @@`. */
interface HunkRange {
	oldStart: number;
	oldCount: number;
	newStart: number;
	newCount: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Ranges of a hunk header; `null` for anything that is not one. */
export function parseHunkHeader(line: string): HunkRange | null {
	const match = HUNK_HEADER.exec(line);
	if (!match) return null;
	return {
		oldStart: Number(match[1]),
		// An omitted count means one line, per the unified-diff grammar.
		oldCount: match[2] === undefined ? 1 : Number(match[2]),
		newStart: Number(match[3]),
		newCount: match[4] === undefined ? 1 : Number(match[4]),
	};
}

/**
 * Classifies one line of a unified diff.
 *
 * `inHunk` matters for content that begins with `--` or `++`: those lines are
 * printed as `---…` and `+++…`, exactly like the file headers above the first
 * hunk. Once a hunk has started, the first character is the only marker.
 */
export function classifyDiffLine(line: string, inHunk = false): DiffLine {
	if (line.startsWith("@@")) return { kind: "hunk", text: line };
	if (!inHunk && (line.startsWith("+++") || line.startsWith("---"))) return { kind: "meta", text: line };
	if (line.startsWith("+")) return { kind: "add", text: line.slice(1) };
	if (line.startsWith("-")) return { kind: "del", text: line.slice(1) };
	if (line.startsWith(" ")) return { kind: "context", text: line.slice(1) };
	// Header lines, "\ No newline at end of file" and the binary marker all
	// land here.
	return { kind: "meta", text: line };
}

export function parseUnifiedDiff(diff: string): ParsedDiff {
	// `"".split("\n")` would yield one empty line, which reads as content.
	if (diff === "") return { lines: [], additions: 0, deletions: 0, binary: false };
	const lines: DiffLine[] = [];
	let additions = 0;
	let deletions = 0;
	// Line numbers only exist inside a hunk: the headers above one count no
	// lines, and a diff cut off mid-hunk simply stops numbering.
	let oldLine = 0;
	let newLine = 0;
	let numbered = false;
	// Headers only exist before the first hunk. Reset this for a multi-file diff
	// so a later file's `---`/`+++` headers are not read as deletions/additions.
	let inHunk = false;
	for (const raw of diff.split("\n")) {
		if (raw.startsWith("diff --git ")) inHunk = false;
		const line = classifyDiffLine(raw, inHunk);
		if (line.kind === "hunk") {
			inHunk = true;
			const range = parseHunkHeader(line.text);
			numbered = range !== null;
			if (range) {
				oldLine = range.oldStart;
				newLine = range.newStart;
			}
		} else if (numbered) {
			if (line.kind === "del") line.oldLine = oldLine++;
			else if (line.kind === "add") line.newLine = newLine++;
			else if (line.kind === "context") {
				line.oldLine = oldLine++;
				line.newLine = newLine++;
			}
		}
		if (line.kind === "add") additions += 1;
		if (line.kind === "del") deletions += 1;
		lines.push(line);
	}
	return {
		lines,
		additions,
		deletions,
		// A binary change has file headers but no hunks; the marker names it.
		binary: lines.some((line) => line.text.startsWith("Binary files")) && !lines.some((line) => line.kind === "hunk"),
	};
}

/**
 * Whether a working-tree change has content on both sides to compare. An added
 * or untracked file has no old side and a deleted file no new one, so the two
 * windows would only show an empty half; renames and merge conflicts keep both.
 */
export function canCompareSides(status: GitChangeStatus): boolean {
	return status === "modified" || status === "renamed" || status === "conflicted";
}

/** One side of a side-by-side row; `line` is absent when the diff had no hunk header. */
export interface SplitCell {
	kind: "add" | "del" | "context";
	text: string;
	line?: number;
}

/**
 * One row of the two-column view: a hunk header spanning both sides, or a
 * change row whose missing side renders as an empty cell.
 */
interface SplitRow {
	kind: "hunk" | "change";
	text?: string;
	left?: SplitCell;
	right?: SplitCell;
}

/**
 * Pairs the unified lines into side-by-side rows, the way a two-pane diff
 * viewer reads: context lines sit at the same height on both sides, and a run
 * of deletions is aligned with the run of additions that replaced it. The
 * shorter side of a run keeps empty cells, and file headers are dropped because
 * the pane's title already names the file.
 */
export function buildSplitRows(lines: DiffLine[]): SplitRow[] {
	const rows: SplitRow[] = [];
	let deletions: SplitCell[] = [];
	let additions: SplitCell[] = [];
	const flush = () => {
		const count = Math.max(deletions.length, additions.length);
		for (let index = 0; index < count; index += 1) {
			const left = deletions[index];
			const right = additions[index];
			rows.push({ kind: "change", ...(left ? { left } : {}), ...(right ? { right } : {}) });
		}
		deletions = [];
		additions = [];
	};

	for (const line of lines) {
		switch (line.kind) {
			case "hunk":
				flush();
				rows.push({ kind: "hunk", text: line.text });
				break;
			case "meta":
				flush();
				break;
			case "context":
				flush();
				rows.push({
					kind: "change",
					left: { kind: "context", text: line.text, ...(line.oldLine === undefined ? {} : { line: line.oldLine }) },
					right: { kind: "context", text: line.text, ...(line.newLine === undefined ? {} : { line: line.newLine }) },
				});
				break;
			case "del":
				deletions.push({ kind: "del", text: line.text, ...(line.oldLine === undefined ? {} : { line: line.oldLine }) });
				break;
			case "add":
				additions.push({ kind: "add", text: line.text, ...(line.newLine === undefined ? {} : { line: line.newLine }) });
				break;
		}
	}
	flush();
	return rows;
}

/** Which windows a side-by-side view has something to put in. */
export type DiffSides = "both" | "before" | "after";

/**
 * Whether a change needs both windows. An edit that only inserts (or only
 * removes) lines leaves the other side with nothing but repeated context and
 * empty cells, so that window would be a blank column worth no width at all.
 */
export function diffSides(additions: number, deletions: number): DiffSides {
	if (deletions === 0 && additions > 0) return "after";
	if (additions === 0 && deletions > 0) return "before";
	return "both";
}

type EditOp = { kind: "context" | "del" | "add"; text: string };

/** Builds a unified diff comparing two text snapshots (used for save-conflict review). */
export function createUnifiedDiff(before: string, after: string, path: string, context = 3): string {
	const oldLines = before.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
	const newLines = after.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
	if (oldLines.length === newLines.length && oldLines.every((line, i) => line === newLines[i])) return "";

	// Trim common prefix and suffix first so large files stay fast even on fallback.
	let prefix = 0;
	while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
	let suffix = 0;
	while (
		suffix < oldLines.length - prefix &&
		suffix < newLines.length - prefix &&
		oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
	) {
		suffix += 1;
	}

	const midOld = oldLines.slice(prefix, oldLines.length - suffix);
	const midNew = newLines.slice(prefix, newLines.length - suffix);
	const ops: EditOp[] = [];
	const pushContext = (lines: string[]) => {
		for (const text of lines) ops.push({ kind: "context", text });
	};
	pushContext(oldLines.slice(0, prefix));

	if (midOld.length * midNew.length <= 400_000) {
		const m = midOld.length;
		const n = midNew.length;
		const cols = n + 1;
		const dp = new Int32Array((m + 1) * cols);
		for (let i = m - 1; i >= 0; i -= 1) {
			for (let j = n - 1; j >= 0; j -= 1) {
				dp[i * cols + j] =
					midOld[i] === midNew[j]
						? dp[(i + 1) * cols + (j + 1)]! + 1
						: Math.max(dp[(i + 1) * cols + j]!, dp[i * cols + (j + 1)]!);
			}
		}
		let i = 0;
		let j = 0;
		while (i < m && j < n) {
			if (midOld[i] === midNew[j]) {
				ops.push({ kind: "context", text: midOld[i]! });
				i += 1;
				j += 1;
			} else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
				ops.push({ kind: "del", text: midOld[i]! });
				i += 1;
			} else {
				ops.push({ kind: "add", text: midNew[j]! });
				j += 1;
			}
		}
		while (i < m) ops.push({ kind: "del", text: midOld[i++]! });
		while (j < n) ops.push({ kind: "add", text: midNew[j++]! });
	} else {
		for (const text of midOld) ops.push({ kind: "del", text });
		for (const text of midNew) ops.push({ kind: "add", text });
	}
	pushContext(oldLines.slice(oldLines.length - suffix));

	// Group changed operations with surrounding context lines into unified hunks.
	const out = [`--- disk/${path}`, `+++ draft/${path}`];
	const changedIdx: number[] = [];
	for (let k = 0; k < ops.length; k += 1) {
		if (ops[k]!.kind !== "context") changedIdx.push(k);
	}
	if (changedIdx.length === 0) return "";

	let oldLine = 1;
	let newLine = 1;
	const oldAt: number[] = [];
	const newAt: number[] = [];
	for (const op of ops) {
		oldAt.push(oldLine);
		newAt.push(newLine);
		if (op.kind !== "add") oldLine += 1;
		if (op.kind !== "del") newLine += 1;
	}

	let groupStart = 0;
	while (groupStart < changedIdx.length) {
		const first = changedIdx[groupStart]!;
		let last = first;
		while (groupStart + 1 < changedIdx.length && changedIdx[groupStart + 1]! - last <= context * 2 + 1) {
			groupStart += 1;
			last = changedIdx[groupStart]!;
		}
		const from = Math.max(0, first - context);
		const to = Math.min(ops.length - 1, last + context);
		const slice = ops.slice(from, to + 1);
		const oldCount = slice.filter((op) => op.kind !== "add").length;
		const newCount = slice.filter((op) => op.kind !== "del").length;
		out.push(`@@ -${oldAt[from]},${oldCount} +${newAt[from]},${newCount} @@`);
		for (const op of slice) {
			const sign = op.kind === "add" ? "+" : op.kind === "del" ? "-" : " ";
			out.push(`${sign}${op.text}`);
		}
		groupStart += 1;
	}
	return out.join("\n");
}
