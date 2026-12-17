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

/**
 * Counts added and removed lines in a unified diff without allocating a
 * `DiffLine[]` array, for collapsed tool-chip badges.
 */
export function countDiffChanges(diff: string): { additions: number; deletions: number } {
	if (!diff) return { additions: 0, deletions: 0 };
	let additions = 0;
	let deletions = 0;
	let inHunk = false;
	let start = 0;
	while (start <= diff.length) {
		const end = diff.indexOf("\n", start);
		const stop = end === -1 ? diff.length : end;
		const len = stop - start;
		if (len > 0) {
			const c0 = diff.charCodeAt(start);
			if (c0 === 100 && diff.startsWith("diff --git ", start)) {
				inHunk = false;
			} else if (c0 === 64 && len >= 2 && diff.charCodeAt(start + 1) === 64) {
				inHunk = true;
			} else if (c0 === 43) {
				// '+' outside a hunk with '+++' is a file header, not an addition.
				if (inHunk || !diff.startsWith("+++", start)) additions += 1;
			} else if (c0 === 45) {
				// '-' outside a hunk with '---' is a file header, not a deletion.
				if (inHunk || !diff.startsWith("---", start)) deletions += 1;
			}
		}
		if (end === -1) break;
		start = end + 1;
	}
	return { additions, deletions };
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
