import { memo, useEffect, useMemo, useState } from "react";

import type { DiffMode } from "@shared/domain/settings";
import type { GitChange, GitCommit, GitDiff } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { lastPathSegment } from "../../../shared/lib/path";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import {
	buildSplitRows,
	canCompareSides,
	diffSides,
	parseUnifiedDiff,
	type DiffLine,
	type DiffLineKind,
	type DiffSides,
	type SplitCell,
} from "../../../shared/lib/diff";
import { orderedGitChanges } from "../../workspace";
import { usePiStore } from "../../../app/store";
import { useUiStore } from "../../../app/settings-store";
import { ChevronLeftIcon, ChevronRightIcon, CrossIcon, TabTrack } from "../../../shared/ui";

/** Leading sign column of a diff line; meta lines carry none. */
const DIFF_SIGNS: Record<DiffLineKind, string> = {
	add: "+",
	del: "-",
	context: " ",
	hunk: "@",
	meta: "",
};

/** Number of diff rows grouped into one `content-visibility: auto` chunk. */
const DIFF_CHUNK_SIZE = 80;

function chunkItems<T>(items: readonly T[], size = DIFF_CHUNK_SIZE): { start: number; slice: T[] }[] {
	const chunks: { start: number; slice: T[] }[] = [];
	for (let start = 0; start < items.length; start += size) {
		chunks.push({ start, slice: items.slice(start, start + size) });
	}
	return chunks;
}

/**
 * The classified diff, ready to read: additions and deletions tinted, hunk
 * headers muted, long lines scrolling horizontally inside the pane instead of
 * widening it. `mode` chooses one column (the unified hunks) or the old and new
 * sides side by side; a one-sided change keeps that mode but drops the window
 * that has nothing of its own to show.
 */
export const DiffView = memo(function DiffView({
	diff,
	mode = "unified",
	showStats = true,
}: {
	diff: GitDiff;
	mode?: DiffMode;
	/** A caller that already prints the totals (a tool chip's heading) hides this row. */
	showStats?: boolean;
}) {
	const t = useT();
	const parsed = useMemo(() => parseUnifiedDiff(diff.diff), [diff.diff]);
	const sides = diffSides(parsed.additions, parsed.deletions);

	if (parsed.binary) return <div className="viewer-message">{t("diff.binary")}</div>;
	if (parsed.lines.length === 0) return <div className="viewer-message">{t("diff.noChanges")}</div>;

	return (
		<div className="diff-view" data-mode={mode}>
			{showStats ? (
				<div className="diff-stats">
					<span className="diff-stats-add">+{parsed.additions}</span>
					<span className="diff-stats-del">−{parsed.deletions}</span>
					{diff.truncated ? <span className="diff-stats-note">{t("diff.truncated")}</span> : null}
				</div>
			) : null}
			{mode === "split" ? <SplitDiff lines={parsed.lines} sides={sides} /> : <UnifiedDiff lines={parsed.lines} />}
		</div>
	);
});

/** One column: every line in git's order, with old and new line numbers. */
function UnifiedDiff({ lines }: { lines: DiffLine[] }) {
	const chunks = useMemo(() => (lines.length > DIFF_CHUNK_SIZE ? chunkItems(lines) : null), [lines]);
	const renderLine = (line: DiffLine, index: number) => (
		// Rows are position-stable output of one parse, so the index is the key.
		<div key={index} className="diff-line" data-kind={line.kind}>
			<span className="diff-lineno">{line.oldLine ?? ""}</span>
			<span className="diff-lineno">{line.newLine ?? ""}</span>
			<span className="diff-sign" aria-hidden="true">
				{DIFF_SIGNS[line.kind]}
			</span>
			<span className="diff-text">{line.text}</span>
		</div>
	);
	if (!chunks) return <>{lines.map((line, index) => renderLine(line, index))}</>;
	return (
		<>
			{chunks.map(({ start, slice }) => (
				<div key={start} className="diff-chunk">
					{slice.map((line, offset) => renderLine(line, start + offset))}
				</div>
			))}
		</>
	);
}

/** One side of a side-by-side row; a missing side keeps the columns aligned. */
function SplitCellView({ cell, side }: { cell?: SplitCell; side: "left" | "right" }) {
	if (!cell) return <div className="diff-cell" data-side={side} data-empty="true" />;
	return (
		<div className="diff-cell" data-side={side} data-kind={cell.kind}>
			<span className="diff-cell-lineno">{cell.line ?? ""}</span>
			<span className="diff-cell-text">{cell.text}</span>
		</div>
	);
}

/**
 * Two equal windows. Every row is a grid child of the same grid — change rows
 * only hide their wrapper with `display: contents` — so both halves keep one
 * edge. A long line wraps inside its own half and sets the height of the
 * pair, so subsequent line numbers remain aligned.
 */
function SplitDiff({ lines, sides }: { lines: DiffLine[]; sides: DiffSides }) {
	const t = useT();
	const rows = useMemo(() => buildSplitRows(lines), [lines]);
	const chunks = useMemo(() => (rows.length > DIFF_CHUNK_SIZE ? chunkItems(rows) : null), [rows]);
	const showBefore = sides !== "after";
	const showAfter = sides !== "before";
	const renderRow = (row: (typeof rows)[number], index: number) =>
		row.kind === "hunk" ? (
			<div key={index} className="diff-split-row" data-kind="hunk">
				{row.text}
			</div>
		) : (
			<div key={index} className="diff-split-row" data-kind="change">
				{showBefore ? <SplitCellView cell={row.left} side="left" /> : null}
				{showAfter ? <SplitCellView cell={row.right} side="right" /> : null}
			</div>
		);
	return (
		<div className="diff-split" data-sides={sides}>
			{showBefore ? (
				<div className="diff-split-head" data-side="left">
					{t("diff.split.before")}
				</div>
			) : null}
			{showAfter ? (
				<div className="diff-split-head" data-side="right">
					{t("diff.split.after")}
				</div>
			) : null}
			{chunks
				? chunks.map(({ start, slice }) => (
						<div key={start} className="diff-split-chunk">
							{slice.map((row, offset) => renderRow(row, start + offset))}
						</div>
					))
				: rows.map((row, index) => renderRow(row, index))}
		</div>
	);
}

/**
 * The previous/position/next trio in a diff pane's header, presentational so
 * the markup test can render it without a store.
 */
export function ChangeSteps({
	order,
	currentPath,
	onOpen,
}: {
	order: readonly GitChange[];
	currentPath: string;
	onOpen: (change: GitChange) => void;
}) {
	const t = useT();
	const index = order.findIndex((entry) => entry.path === currentPath);
	if (index < 0 || order.length < 2) return null;
	const previous = index > 0 ? order[index - 1] : undefined;
	const next = order[index + 1];

	return (
		<>
			<button
				className="link-button icon-button"
				aria-label={t("diff.previousChange")}
				title={t("diff.previousChange")}
				disabled={!previous}
				onClick={() => previous && onOpen(previous)}
			>
				<ChevronLeftIcon />
			</button>
			<span className="viewer-meta" title={t("diff.changePosition")}>
				{`${index + 1}/${order.length}`}
			</span>
			<button
				className="link-button icon-button"
				aria-label={t("diff.nextChange")}
				title={t("diff.nextChange")}
				disabled={!next}
				onClick={() => next && onOpen(next)}
			>
				<ChevronRightIcon />
			</button>
		</>
	);
}

/** One changed file's comparison, inline in the main area. */
export function DiffPane({
	change,
	commit,
	onClose,
}: {
	change: GitChange;
	/** Set when `change` belongs to this commit: the diff reads that tree, not HEAD. */
	commit?: GitCommit;
	onClose: () => void;
}) {
	const t = useT();
	const [diff, setDiff] = useState<GitDiff | null>(null);
	const [failed, setFailed] = useState(false);
	const cwd = usePiStore((state) => state.cwd);
	const storedMode = useUiStore((state) => state.diffMode);
	const setDiffMode = useUiStore((state) => state.setDiffMode);
	const changes = usePiStore((state) => state.gitStatus?.changes);
	const commitFiles = usePiStore((state) => state.commitFiles);
	const openDiff = usePiStore((state) => state.openDiff);
	const openCommitFile = usePiStore((state) => state.openCommitFile);
	const order = useMemo(
		() => orderedGitChanges(commit ? (commitFiles ?? []) : (changes ?? [])),
		[commit, commitFiles, changes],
	);
	const canSplit = canCompareSides(change.status);
	const mode: DiffMode = canSplit ? storedMode : "unified";
	useEscapeToClose(onClose);

	const commitHash = commit?.hash;
	const liveChanges = commit ? null : changes;
	useEffect(() => {
		let cancelled = false;
		const read = commitHash
			? window.pi
					.gitShow(cwd, commitHash, change.path)
					.then((next) => ({ path: change.path, diff: next.diff, truncated: next.truncated }))
			: window.pi.gitDiff(cwd, change.path);
		read.then(
			(next) => {
				if (cancelled) return;
				// Unrelated workspace edits trigger `liveChanges`; preserve the previous
				// object when this file's diff is byte-identical so `DiffView` bails out.
				setDiff((prev) =>
					prev && prev.path === next.path && prev.diff === next.diff && prev.truncated === next.truncated ? prev : next,
				);
			},
			() => {
				if (!cancelled) setFailed(true);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [cwd, change.path, commitHash, liveChanges]);

	return (
		<section className="viewer-pane">
			<div className="viewer-pane-header">
				<div className="viewer-title">
					<div className="viewer-name">{lastPathSegment(change.path)}</div>
					<div className="viewer-path" title={change.path}>
						{change.oldPath ? `${change.oldPath} → ${change.path}` : change.path}
					</div>
				</div>
				<div className="head-actions">
					<ChangeSteps order={order} currentPath={change.path} onOpen={commit ? openCommitFile : openDiff} />
					{canSplit ? (
						<TabTrack className="panel-tabs" activeKey={storedMode} role="group" aria-label={t("diff.mode")}>
							<button
								className="panel-tab"
								data-active={storedMode === "unified"}
								aria-pressed={storedMode === "unified"}
								title={t("diff.mode.unified")}
								onClick={() => void setDiffMode("unified")}
							>
								{t("diff.mode.unifiedShort")}
							</button>
							<button
								className="panel-tab"
								data-active={storedMode === "split"}
								aria-pressed={storedMode === "split"}
								title={t("diff.mode.split")}
								onClick={() => void setDiffMode("split")}
							>
								{t("diff.mode.splitShort")}
							</button>
						</TabTrack>
					) : null}
					<button className="link-button icon-button" aria-label={t("viewer.close")} onClick={onClose}>
						<CrossIcon />
					</button>
				</div>
			</div>
			<div className="viewer-body" data-loading={diff ? undefined : true}>
				{diff ? (
					<DiffView diff={diff} mode={mode} />
				) : (
					<div className="viewer-message">{failed ? t("diff.loadFailed") : "…"}</div>
				)}
			</div>
		</section>
	);
}
