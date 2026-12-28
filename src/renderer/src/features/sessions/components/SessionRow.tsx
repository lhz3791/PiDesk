/**
 * One session row and the parts every row shares.
 *
 * The rail shows several projects at once now, so a row can name a session of
 * a folder that is not on screen. It carries that folder into every action: the
 * drag that opens a pane, the rename that has to refresh its own listing, and
 * the click that moves the main column there. Keeping those rules here means
 * the project group only decides which rows exist, not how they behave.
 */
import {
	type CSSProperties,
	type DragEvent,
	type ReactNode,
	createContext,
	memo,
	useCallback,
	useContext,
	useRef,
	useState,
} from "react";

import { harnessDisplayName, harnessOfSession } from "@shared/domain/harness";
import type { Locale } from "@shared/domain/settings";
import type { SessionSummary } from "@shared/protocol/types";

import { formatRelativeTime, useT } from "../../../i18n";
import { canArchive } from "../../../app/session-harness";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { HarnessLogo, Icon } from "../../../shared/ui";
import { SESSION_DRAG_TYPE, sessionDragData } from "../../split/model";
import type { MetricTone } from "../../chat";
import { sessionRowHint } from "../lib/session-title";
import { RenameField } from "./ArchivedSessionRow";

export { ArchivedSessionRow } from "./ArchivedSessionRow";

function ForkBranchIcon() {
	return (
		<Icon className="session-fork-mark" size={11}>
			<path d="M4 4v6q0 5 5 5h11m-5-5 5 5-5 5" />
		</Icon>
	);
}

function PinMark() {
	return (
		<Icon className="session-pin-mark" size={11}>
			<path className="icon-surface" d="m14 2 8 8-2.5.5-5 5-.5 4L4.5 10l4-.5 5-5Z" />
			<path d="m9 15-6 6" />
		</Icon>
	);
}

/** Keep the ring and tick in one coordinate system at fractional display scales. */
function SelectionMark({ selected }: { selected: boolean }) {
	return (
		<Icon className="selection-mark" size={15}>
			<circle cx="12" cy="12" r="11" strokeWidth={2} />
			{selected ? <path d="M6 12 10 16 18 8" strokeWidth={2.7} /> : null}
		</Icon>
	);
}

function SessionMark({ state, tone, label }: RowMark) {
	return (
		<span className="session-mark" data-state={state} data-tone={tone} role="img" aria-label={label}>
			{state === "running" ? (
				<Icon size={20}>
					<g strokeWidth={2.2}>
						<circle cx="12" cy="12" r="10.5" opacity={0.22} />
						<path d="M12 1.5a10.5 10.5 0 0 1 9.09 15.75" />
					</g>
				</Icon>
			) : null}
		</span>
	);
}

/** Shape of the run indicator a row carries, when the row has one. */
export interface RowMark {
	state: "running" | "finished";
	tone?: MetricTone;
	label: string;
}

export function SessionRowText({
	entry,
	locale,
	title,
	editor,
	forked,
	pinned,
	mark,
}: {
	entry: SessionSummary;
	locale: Locale;
	title: string;
	editor?: ReactNode;
	/** True when this row sits under the session it was forked from. */
	forked?: boolean;
	/** True when the user pinned this session to the top of its project. */
	pinned?: boolean;
	/** Active run spinner or unseen completion dot wrapped around the harness logo. */
	mark?: RowMark;
}) {
	const harness = harnessOfSession(entry);
	const harnesses = usePiStore((state) => state.harnesses);
	const harnessLabel = harnessDisplayName(harness, harnesses);
	return (
		<span className="session-row-text">
			<span
				className="session-harness-badge"
				data-harness={harness}
				data-run={mark?.state}
				title={harnessLabel}
				aria-label={harnessLabel}
			>
				<HarnessLogo harness={harness} size={12} />
				{mark ? <SessionMark state={mark.state} tone={mark.tone} label={mark.label} /> : null}
			</span>
			{editor ?? (
				<span className="session-item-title">
					{pinned ? <PinMark /> : null}
					{forked ? <ForkBranchIcon /> : null}
					{title}
				</span>
			)}
			{!editor ? <span className="session-item-age">{formatRelativeTime(entry.modified, locale)}</span> : null}
		</span>
	);
}

/**
 * A row while selection mode is on: the whole row is the toggle, so the open
 * button and the menu step aside for the selection mark.
 */
export function SelectingSessionRow({
	entry,
	locale,
	title,
	selected,
	onToggle,
	mark,
	archived,
	active,
	indent,
	forked,
	pinned,
}: {
	entry: SessionSummary;
	locale: Locale;
	title: string;
	selected: boolean;
	onToggle: (range: boolean) => void;
	mark?: RowMark;
	archived?: boolean;
	active?: boolean;
	indent?: number;
	forked?: boolean;
	pinned?: boolean;
}) {
	return (
		<button
			className="session-row"
			// Archived rows keep their list marker through the selection view; live
			// rows carry their active state instead.
			{...(archived ? { "data-archived": "true" } : { "data-active": active ? "true" : "false" })}
			data-run={mark?.state}
			data-selected={selected}
			aria-pressed={selected}
			style={indent ? ({ "--fork-indent": `${indent}px` } as CSSProperties) : undefined}
			title={sessionRowHint(entry, title, locale)}
			onClick={(event) => onToggle(event.shiftKey)}
		>
			<SelectionMark selected={selected} />
			<SessionRowText entry={entry} locale={locale} title={title} forked={forked} pinned={pinned} mark={mark} />
		</button>
	);
}

interface RowMenuProps {
	/** Toggles this session's pin; absent on archived rows, which cannot pin. */
	onTogglePin?: () => void;
	pinned?: boolean;
	onRename?: () => void;
	onArchive?: () => void;
	onRestore?: () => void;
	onDelete: () => void;
	disabled: boolean;
}

/**
 * Per-row overflow menu: keeps rename and destructive actions out of the way.
 * Archived rows use the same menu with restore in place of rename and archive,
 * so a row is addressed the same way in both lists.
 */
export function RowMenu({ onTogglePin, pinned, onRename, onArchive, onRestore, onDelete, disabled }: RowMenuProps) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	// One shape for every action; rename and pin only touch the rail or pi's own
	// metadata, so they stay clickable while the batch actions are greyed out.
	const items = [
		...(onTogglePin
			? [{ label: pinned ? t("sidebar.unpin") : t("sidebar.pin"), blocked: false, run: onTogglePin }]
			: []),
		...(onRename ? [{ label: t("sidebar.rename"), blocked: false, run: onRename }] : []),
		...(onArchive ? [{ label: t("sidebar.archive"), blocked: disabled, run: onArchive }] : []),
		...(onRestore ? [{ label: t("sidebar.restore"), blocked: disabled, run: onRestore }] : []),
		{ label: t("sidebar.delete"), destructive: true, blocked: disabled, run: onDelete },
	];

	return (
		<div className="row-menu" ref={ref}>
			<button
				className="row-menu-trigger"
				aria-label={t("sidebar.sessionActions")}
				aria-expanded={open}
				onClick={(event) => {
					event.stopPropagation();
					setOpen((value) => !value);
				}}
			>
				<span className="row-menu-dots" aria-hidden="true">
					<i />
					<i />
					<i />
				</span>
			</button>
			{open ? (
				<div className="row-menu-popover" role="menu">
					{items.map((item) => (
						<button
							key={item.label}
							className="row-menu-item"
							role="menuitem"
							data-destructive={item.destructive ? "true" : undefined}
							disabled={item.blocked}
							onClick={(event) => {
								event.stopPropagation();
								setOpen(false);
								item.run();
							}}
						>
							{item.label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

export const SessionTouchDrag = createContext<((event: TouchEvent, path: string, cwd: string) => void) | null>(null);

/** Hands a live session row to the transcript's split drop target. */
function startSessionDrag(event: DragEvent<HTMLDivElement>, path: string, cwd: string): void {
	if (!event.dataTransfer) return;
	event.dataTransfer.setData(SESSION_DRAG_TYPE, sessionDragData(path, cwd));
	// Other apps still read the plain path; our own drop target prefers the typed
	// payload, which also names the project the pane has to boot in.
	event.dataTransfer.setData("text/plain", path);
	event.dataTransfer.effectAllowed = "copy";
	event.currentTarget.dataset.dragging = "true";
}

interface LiveRowProps {
	entry: SessionSummary;
	/** The project the row belongs to; opening it moves the main column there. */
	projectKey: string;
	cwd: string;
	title: string;
	depth: number;
	parentTitle?: string;
	isActive: boolean;
	/** True when the user pinned this session to the top of its project. */
	pinned: boolean;
	markState?: "running" | "finished";
	markTone?: MetricTone;
	markLabel?: string;
	selecting: boolean;
	selected: boolean;
	renaming: boolean;
	ready: boolean;
	onRenameStart: (path: string) => void;
	onRenameEnd: () => void;
}

/** One live session row of a project. */
export const LiveSessionRow = memo(function LiveSessionRow({
	entry,
	projectKey,
	cwd,
	title,
	depth,
	parentTitle,
	isActive,
	pinned,
	markState,
	markTone,
	markLabel,
	selecting,
	selected,
	renaming,
	ready,
	onRenameStart,
	onRenameEnd,
}: LiveRowProps) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const togglePinnedSession = useUiStore((state) => state.togglePinnedSession);
	const openWorkspaceSession = usePiStore((state) => state.openWorkspaceSession);
	const startTouchDrag = useContext(SessionTouchDrag);
	const toggleSelection = usePiStore((state) => state.toggleSelection);
	const renameSession = usePiStore((state) => state.renameSession);
	const locked = usePiStore(
		(state) => state.sessionPreview?.locked === true && state.sessionPreview.summary.path === entry.path,
	);
	const archivable = usePiStore((state) => canArchive(state, entry.path));
	const archiveOne = usePiStore((state) => state.archiveOne);
	const deleteOne = usePiStore((state) => state.deleteOne);
	const forkIndent = Math.min(depth, 3) * 10;
	const rowStyle = depth > 0 ? ({ "--fork-indent": `${forkIndent}px` } as CSSProperties) : undefined;
	const mark: RowMark | undefined =
		markState && markLabel ? { state: markState, tone: markTone, label: markLabel } : undefined;
	const startRename = () => onRenameStart(entry.path);

	if (selecting) {
		return (
			<SelectingSessionRow
				entry={entry}
				locale={locale}
				title={title}
				selected={selected}
				onToggle={(range) => toggleSelection(entry.path, { range })}
				mark={mark}
				active={isActive}
				indent={forkIndent}
				forked={depth > 0}
				pinned={pinned}
			/>
		);
	}

	const harness = harnessOfSession(entry);
	const canRename = !locked && harness !== "gemini" && harness !== "claude";
	const draggable = !renaming && !isActive;
	return (
		<div
			className="session-row"
			data-active={isActive}
			data-run={mark?.state}
			data-forked={depth > 0 ? "true" : undefined}
			draggable={draggable}
			onDragStart={draggable ? (event) => startSessionDrag(event, entry.path, cwd) : undefined}
			onDragEnd={(event) => {
				delete event.currentTarget.dataset.dragging;
			}}
			style={rowStyle}
			onClick={renaming ? undefined : () => void openWorkspaceSession(projectKey, entry.path)}
			onDoubleClick={renaming || !canRename ? undefined : startRename}
		>
			{/* The run mark rides inside the harness logo slot so it survives the rename view:
			    the session keeps streaming while its name is being edited. */}
			{renaming ? (
				<span className="session-open">
					<SessionRowText
						entry={entry}
						locale={locale}
						title={title}
						mark={mark}
						editor={
							<RenameField
								initial={title}
								onCommit={(value) => {
									onRenameEnd();
									const next = value.trim();
									if (next !== title) void renameSession(entry.path, next, projectKey);
								}}
								onCancel={onRenameEnd}
							/>
						}
					/>
				</span>
			) : (
				<button
					className="session-open"
					aria-current={isActive ? "true" : undefined}
					draggable={draggable}
					onTouchStart={
						draggable && startTouchDrag ? (event) => startTouchDrag(event.nativeEvent, entry.path, cwd) : undefined
					}
					title={`${sessionRowHint(entry, title, locale)}\n${t("sidebar.doubleClickRename")}${
						parentTitle ? `\n${t("sidebar.forkedFrom", { title: parentTitle })}` : ""
					}`}
				>
					<SessionRowText entry={entry} locale={locale} title={title} forked={depth > 0} pinned={pinned} mark={mark} />
				</button>
			)}
			<RowMenu
				onTogglePin={() => void togglePinnedSession(entry.path)}
				pinned={pinned}
				onRename={canRename ? startRename : undefined}
				onArchive={archivable ? () => void archiveOne(entry.path) : undefined}
				onDelete={() => void deleteOne(entry.path)}
				disabled={!ready || locked}
			/>
		</div>
	);
});
