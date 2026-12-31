import { memo, useMemo, useState, type DragEvent } from "react";

import type { GitChange, GitChangeStatus, GitCommit, GitStatus } from "@shared/protocol/types";

import { useT, type MessageKey } from "../../../i18n";
import { ArrowLeftIcon, DisclosureIcon, FileGlyph, FolderIcon } from "../../../shared/ui";
import { startFileDrag } from "../../../shared/lib/file-drag";
import { absolutePathOf } from "../../../shared/lib/path";
import { buildGitTree, changeTotals, collectDirPaths, flattenGitTree, type GitTreeRow } from "../lib/git-tree";
import { usePiStore } from "../../../app/store";
import { TreeRows } from "./TreeRows";
import { GitHistory } from "./GitHistory";

/**
 * One glyph per row. Git's porcelain pairs (`??` for untracked, `UU` for
 * unmerged, `MM` for staged and edited again) and a bare `?` both read as a
 * broken icon in a column this narrow, so untracked takes the editors' `U` and
 * an unmerged file `!`; the tooltip still spells out which side changed.
 */
const STATUS_GLYPHS: Record<GitChangeStatus, string> = {
	added: "A",
	modified: "M",
	deleted: "D",
	renamed: "R",
	untracked: "U",
	conflicted: "!",
};

const STATUS_KEYS: Record<GitChangeStatus, MessageKey> = {
	added: "git.status.added",
	modified: "git.status.modified",
	deleted: "git.status.deleted",
	renamed: "git.status.renamed",
	untracked: "git.status.untracked",
	conflicted: "git.status.conflicted",
};

function changeTitle(change: GitChange, t: (key: MessageKey) => string): string {
	const parts = [t(STATUS_KEYS[change.status])];
	if (change.staged && change.status !== "untracked") parts.push(t("git.staged"));
	if (change.unstaged && change.status !== "conflicted") parts.push(t("git.unstaged"));
	return parts.join(" · ");
}

/** The tree as rows, shared by the working changes and a commit's files. */
function renderTreeRows(
	rows: GitTreeRow[],
	expanded: ReadonlySet<string> | null,
	toggleDir: (path: string) => void,
	openPath: string | null,
	onOpenFile: (change: GitChange) => void,
	t: (key: MessageKey) => string,
	/** Repository toplevel, which turns a row's relative path into the drag payload. */
	repository: string | null,
) {
	return (
		<TreeRows rows={rows}>
			{({ node, depth }) => {
				const indent = { paddingLeft: 6 + Math.min(depth, 6) * 12 };
				if (node.kind === "dir") {
					const open = expanded === null || expanded.has(node.path);
					return (
						<button
							key={node.path}
							className="git-row git-dir"
							aria-expanded={open}
							style={indent}
							title={node.path}
							onClick={() => toggleDir(node.path)}
						>
							<DisclosureIcon expanded={open} />
							<FolderIcon size={15} open={open} />
							<span className="git-row-name">{node.name}</span>
							<span className="git-dir-count" aria-hidden="true">
								{node.count}
							</span>
						</button>
					);
				}
				const { change } = node;
				// Dragging names the file on disk, which a deleted one no longer has; the row
				// stays a plain button there instead of promising a path the agent cannot read.
				const draggable = repository !== null && change.status !== "deleted";
				return (
					<button
						key={`${change.path} ${change.oldPath ?? ""}`}
						className="git-row"
						data-status={change.status}
						data-open={openPath === change.path}
						draggable={draggable}
						style={indent}
						title={`${changeTitle(change, t)}\n${change.oldPath ? `${change.oldPath} → ` : ""}${change.path}`}
						onDragStart={(event: DragEvent<HTMLElement>) => {
							if (draggable) startFileDrag(event, absolutePathOf(repository, change.path));
						}}
						onClick={() => onOpenFile(change)}
					>
						<FileGlyph size={15} />
						<span className="git-row-name">{node.name}</span>
						<span className="git-row-letters" aria-hidden="true">
							{STATUS_GLYPHS[change.status]}
						</span>
					</button>
				);
			}}
		</TreeRows>
	);
}

/**
 * The selected commit's file area, in the slot the working changes' summary and
 * tree otherwise hold: a header naming the browsing context, then the commit's
 * changed files as the same rows the working tree uses, where a click opens one
 * file's comparison within that commit.
 *
 * Presentational on purpose: the store owns the fetch and the selection, and
 * tests render this directly. A commit's tree never moves, so unlike the
 * working tree this list never refreshes; `files` being `null` means the read
 * is still in flight (or failed, which `failed` reports).
 */
export function CommitChanges({
	commit,
	files,
	failed,
	openPath,
	onOpenFile,
	onClose,
}: {
	commit: GitCommit;
	/** The commit's changed files in display order; `null` while loading. */
	files: GitChange[] | null;
	failed: boolean;
	openPath: string | null;
	onOpenFile: (change: GitChange) => void;
	onClose: () => void;
}) {
	const t = useT();
	// A commit's rows name files of that commit's tree; the drag payload is the
	// path in today's checkout, which is where pi reads them.
	const repository = usePiStore((state) => state.gitStatus?.root ?? null);
	// `null` means every folder is open, the tree's initial reading; a commit's
	// read-only tree is a browsing context of its own, so this arrangement does
	// not carry to or from the working changes' tree.
	const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null);
	const tree = useMemo(() => buildGitTree(files ?? []), [files]);
	const dirPaths = useMemo(() => collectDirPaths(tree), [tree]);
	const rows = useMemo(() => flattenGitTree(tree, expanded ?? new Set(dirPaths)), [tree, expanded, dirPaths]);
	const toggleDir = (path: string) => {
		setExpanded((prev) => {
			const next = new Set(prev ?? dirPaths);
			if (!next.delete(path)) next.add(path);
			return next;
		});
	};

	return (
		<>
			<div className="git-commit-head">
				<span className="git-commit-head-name" title={commit.subject || t("git.noSubject")}>
					{commit.subject || t("git.noSubject")}
				</span>
				<span className="git-commit-head-hash">{commit.shortHash}</span>
				<button
					className="git-commit-head-back"
					aria-label={t("git.commitFilesBack")}
					title={t("git.commitFilesBack")}
					onClick={onClose}
				>
					<ArrowLeftIcon />
				</button>
			</div>
			<div className="git-changes">
				{failed ? (
					<div className="hint git-hint">{t("git.commitFilesFailed")}</div>
				) : files === null ? (
					<div className="hint git-hint">…</div>
				) : rows.length === 0 ? (
					<div className="hint git-hint">{t("git.commitNoFiles")}</div>
				) : (
					renderTreeRows(rows, expanded, toggleDir, openPath, onOpenFile, t, repository)
				)}
			</div>
		</>
	);
}

/**
 * The git tab's body: a collapsible directory tree of changed files with the
 * commit history under it.
 *
 * By default the tree lists the working tree's changes — the number that moves
 * while a run writes files, summed in the row above the list — and a click
 * opens the change's comparison inline in the main area (the store's
 * `diffChange`), where the transcript otherwise is, a second click on the same
 * row closing it again. When a history entry is selected, the whole area is
 * handed to `CommitChanges`: the store has read that commit's files and opened
 * its first one already.
 *
 * It renders whatever status the section hands it — the fetch lives in the
 * workspace panel, which owns the shared header with the refresh action.
 * Folders only expand: their `data-expanded` is an open/closed state, never
 * the selected look a file row's `data-open` carries.
 */
export const GitPanel = memo(function GitPanel({
	status,
	commits,
	hasMoreCommits = false,
	unavailable,
}: {
	status: GitStatus | null;
	/** Recent commits, newest first; an empty list hides the history section. */
	commits: GitCommit[];
	hasMoreCommits?: boolean;
	unavailable: boolean;
}) {
	const t = useT();
	const openDiff = usePiStore((state) => state.openDiff);
	const openCommit = usePiStore((state) => state.openCommit);
	const closeCommit = usePiStore((state) => state.closeCommit);
	const openCommitFile = usePiStore((state) => state.openCommitFile);
	const loadMoreCommits = usePiStore((state) => state.loadMoreCommits);
	const diffChange = usePiStore((state) => state.diffChange);
	const diffCommit = usePiStore((state) => state.diffCommit);
	const commitFile = usePiStore((state) => state.commitFile);
	const commitFiles = usePiStore((state) => state.commitFiles);
	const commitFilesFailed = usePiStore((state) => state.commitFilesFailed);
	// The status prop is the render's source of truth (the section fetches it), so
	// drags join a row's relative path to this root rather than the store's copy.
	const repository = status?.root ?? null;
	// `null` means every folder is open, which is the initial reading; from the
	// first toggle on, this holds the user's own arrangement and a refresh
	// (a settled run can bump the epoch many times a day) keeps it.
	const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null);

	const browsing = diffCommit !== null;
	const changes = status?.changes ?? [];

	const tree = useMemo(() => buildGitTree(status?.changes ?? []), [status]);
	const dirPaths = useMemo(() => collectDirPaths(tree), [tree]);
	const rows = useMemo(() => flattenGitTree(tree, expanded ?? new Set(dirPaths)), [tree, expanded, dirPaths]);
	const totals = useMemo(() => changeTotals(status?.changes ?? []), [status]);

	const toggleDir = (path: string) => {
		setExpanded((prev) => {
			const next = new Set(prev ?? dirPaths);
			if (!next.delete(path)) next.add(path);
			return next;
		});
	};

	return (
		<>
			{/* The working tree's size at a glance: it is the number that moves while a
			    run writes files, so it sits above the list rather than in a tooltip.
			    A selected commit replaces both with its own header and tree. */}
			{browsing && diffCommit ? (
				<CommitChanges
					commit={diffCommit}
					files={commitFiles}
					failed={commitFilesFailed}
					openPath={commitFile?.path ?? null}
					onOpenFile={openCommitFile}
					onClose={closeCommit}
				/>
			) : (
				<>
					{!unavailable && changes.length > 0 ? (
						<div className="git-summary">
							<span className="git-summary-files">
								{t(changes.length === 1 ? "git.changedFilesOne" : "git.changedFiles", { count: changes.length })}
							</span>
							{totals.additions > 0 ? <span className="git-summary-add">+{totals.additions}</span> : null}
							{totals.deletions > 0 ? <span className="git-summary-del">−{totals.deletions}</span> : null}
						</div>
					) : null}
					<div className="git-changes">
						{unavailable ? <div className="hint git-hint">{t("git.noRepository")}</div> : null}
						{!unavailable && rows.length === 0 ? <div className="hint git-hint">{t("git.clean")}</div> : null}
						{renderTreeRows(rows, expanded, toggleDir, diffChange?.path ?? null, openDiff, t, repository)}
					</div>
				</>
			)}
			<GitHistory
				commits={commits}
				hasMore={hasMoreCommits}
				onLoadMore={loadMoreCommits}
				openHash={diffCommit?.hash ?? null}
				onOpen={openCommit}
			/>
		</>
	);
});
