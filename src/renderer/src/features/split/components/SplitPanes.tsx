import { memo, useCallback, useMemo, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";

import type { Locale } from "@shared/domain/settings";
import type { SessionSummary } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { readOnlySession } from "../../../app/session-harness";
import { usePiStore } from "../../../app/store";
import { useUiStore } from "../../../app/settings-store";
import {
	EarlierMessages,
	ToolDisclosures,
	TranscriptCwdContext,
	TranscriptList,
	TranscriptReadOnlyContext,
	TranscriptScrollbar,
	TranscriptToolsContext,
	TranscriptView,
	activeBlock,
	currentRate,
	formatRateValue,
	useStickToBottom,
	useTranscriptTail,
} from "../../chat";
import { SessionHeaderActions, activeSessionTitle, sessionTitle, useActiveSessionTitle } from "../../sessions";
import { CrossIcon } from "../../../shared/ui";
import { PANE_DRAG_TYPE, paneStatusLabel, splitPaths, type SplitPane } from "../model";

function paneStatusText(t: ReturnType<typeof useT>, pane: SplitPane): string {
	return t(paneStatusLabel(pane.status, pane.view.session));
}

/**
 * The pane's session title, from its own project's listing when the row exists.
 *
 * A pane may belong to another project, whose rows live in the workspace map
 * rather than in the open folder's flat list.
 */
function titleOf(
	pane: SplitPane,
	sessions: SessionSummary[],
	workspaces: Record<string, { sessions: SessionSummary[] }>,
	locale: Locale,
): string {
	const own = pane.workspaceKey ? workspaces[pane.workspaceKey]?.sessions : undefined;
	const listing = own ?? sessions;
	const listed =
		listing.find((entry) => entry.path === pane.path) ?? sessions.find((entry) => entry.path === pane.path);
	if (listed) return sessionTitle(listed, locale);
	const firstUserMessage = pane.view.items.find((item) => item.kind === "user")?.text ?? "";
	return activeSessionTitle(
		{ sessionName: pane.view.session?.sessionName, sessionFile: pane.path },
		listing,
		firstUserMessage,
		locale,
	);
}

/**
 * Reordering, shared by every header of one grid.
 *
 * One object instead of per-pane handlers keeps the memoized panes from
 * re-rendering while a turn streams in another cell: it only changes when a drag
 * starts, crosses into another pane, or ends.
 */
interface PaneDrag {
	dragging: string | null;
	target: { path: string; after: boolean } | null;
	onStart(event: DragEvent<HTMLElement>, path: string): void;
	onOver(event: DragEvent<HTMLElement>, path: string): void;
	onLeave(event: DragEvent<HTMLElement>, path: string): void;
	onDrop(event: DragEvent<HTMLElement>, path: string): void;
	onEnd(): void;
}

interface PaneHeaderProps {
	path: string;
	title: string;
	drag: PaneDrag;
	tone?: "error" | "live";
	active?: boolean;
	status?: string;
	onFocus?: () => void;
	onClose?: () => void;
	closeLabel?: string;
	actions?: ReactNode;
}

const PaneHeader = memo(function PaneHeader({
	path,
	title,
	drag,
	tone,
	active,
	status,
	onFocus,
	onClose,
	closeLabel,
	actions,
}: PaneHeaderProps) {
	const t = useT();
	const dropping = drag.target?.path === path ? (drag.target.after ? "after" : "before") : undefined;
	return (
		<div
			className="split-pane-head"
			data-active={active ? "true" : undefined}
			// The title band is the pane's handle: dragging it moves the cell itself.
			draggable
			data-dragging={drag.dragging === path ? "true" : undefined}
			data-drop={dropping}
			onDragStart={(event) => drag.onStart(event, path)}
			onDragOver={(event) => drag.onOver(event, path)}
			onDragLeave={(event) => drag.onLeave(event, path)}
			onDrop={(event) => drag.onDrop(event, path)}
			onDragEnd={drag.onEnd}
		>
			{active ? (
				<div className="split-pane-title" title={title}>
					<span className="split-pane-name">{title}</span>
					{status ? <span className="split-pane-status">{status}</span> : null}
				</div>
			) : (
				<button type="button" className="split-pane-title" title={t("split.focus")} onClick={onFocus}>
					<span className="split-pane-name">{title}</span>
					<span className="split-pane-status" data-tone={tone}>
						{status}
					</span>
				</button>
			)}
			{actions}
			{onClose ? (
				<button
					type="button"
					className="split-pane-close"
					title={closeLabel ?? t("split.close")}
					aria-label={closeLabel ?? t("split.close")}
					onClick={onClose}
				>
					<CrossIcon />
				</button>
			) : null}
		</div>
	);
});

/** Isolate rate updates from the active pane shell. */
const ActivePaneRate = memo(function ActivePaneRate() {
	const isStreaming = usePiStore((state) => Boolean(state.session?.isStreaming));
	const rate = formatRateValue(usePiStore((state) => currentRate(state.liveRate, state.rateSample)));
	return rate && isStreaming ? <span className="split-pane-rate">{rate}</span> : null;
});

/** The active column: the same store-bound transcript, inside the grid's cell. */
const ActivePane = memo(function ActivePane({
	drag,
	focused,
}: {
	drag: PaneDrag;
	/** Whether the main column is where the user last worked; otherwise it reads as a pane. */
	focused: boolean;
}) {
	const t = useT();
	const isStreaming = usePiStore((state) => Boolean(state.session?.isStreaming));
	const isCompacting = usePiStore((state) => Boolean(state.session?.isCompacting));
	const activePath = usePiStore((state) => state.activePath);
	const hasExtras = usePiStore((state) => state.extraPanes.length > 0);
	const closeActivePane = usePiStore((state) => state.closeActivePane);
	const status = usePiStore((state) => state.status);
	const openingPath = usePiStore((state) => state.opening?.path);
	const locked = usePiStore(readOnlySession);
	const title = useActiveSessionTitle(openingPath, locked?.summary);
	const onClose = useCallback(() => void closeActivePane(), [closeActivePane]);
	const actions = useMemo(() => <SessionHeaderActions showStatus={false} />, []);
	const statusLabel = locked ? t("preview.readOnly") : t(paneStatusLabel(status, { isStreaming, isCompacting }));
	return (
		<section className="split-pane" data-active={focused ? "true" : undefined} aria-label={t("split.focused")}>
			<PaneHeader
				path={activePath ?? ""}
				title={title}
				drag={drag}
				active
				// The head names the process state for every cell, the selected one
				// included: the topbar's pill left with the topbar.
				status={openingPath ? t("transcript.opening") : statusLabel}
				onClose={hasExtras ? onClose : undefined}
				closeLabel={t("split.closeMain")}
				actions={openingPath ? null : actions}
			/>
			<div className="split-pane-body">
				<TranscriptView />
				{/* The same floating badge the panes carry: the status bar reports the
				    active session, while each cell shows its own rate. */}
				{locked ? null : <ActivePaneRate />}
			</div>
		</section>
	);
});

/** One extra pane: its own scroll, its own transcript, no actions on the active one. */
const PaneBody = memo(function PaneBody({ pane }: { pane: SplitPane }) {
	const t = useT();
	const streaming = pane.view.streaming !== null;
	const { ref, atBottom, scrollToBottom, setScrollTop, beginScrollbarDrag } = useStickToBottom<HTMLDivElement>([
		pane.view.items,
		streaming,
	]);
	const active = useMemo(() => (streaming ? undefined : activeBlock(pane.view.items)), [pane.view.items, streaming]);
	const rate = formatRateValue(currentRate(pane.view.rate, pane.view.rateSample));
	const showEmpty = pane.view.items.length === 0 && !streaming;
	const { history, tail } = useTranscriptTail(pane.view.items, streaming);

	return (
		<>
			<div className="transcript" ref={ref}>
				<div className="transcript-inner">
					<EarlierMessages
						container={ref}
						offset={pane.view.transcriptOffset}
						loading={pane.view.loadingEarlier}
						panePath={pane.path}
					/>
					<ToolDisclosures key={pane.path}>
						<TranscriptCwdContext.Provider value={pane.cwd}>
							{showEmpty ? (
								<div className="empty-state">
									<p>{pane.status === "error" ? (pane.message ?? t("split.noMessages")) : t("split.noMessages")}</p>
								</div>
							) : (
								<TranscriptToolsContext.Provider value={pane.view.tools}>
									<TranscriptReadOnlyContext.Provider value={true}>
										<TranscriptList
											key={pane.path}
											items={history}
											active={active}
											containerRef={ref}
											live={
												streaming
													? { streaming: pane.view.streaming, tools: pane.view.tools, following: atBottom }
													: undefined
											}
										/>
									</TranscriptReadOnlyContext.Provider>
								</TranscriptToolsContext.Provider>
							)}
							{tail}
						</TranscriptCwdContext.Provider>
					</ToolDisclosures>
				</div>
			</div>
			{atBottom ? null : (
				<button
					type="button"
					className="jump-to-bottom"
					onClick={scrollToBottom}
					title={t("transcript.jumpToBottom")}
					aria-label={t("transcript.jumpToBottom")}
				>
					{t("transcript.jumpToBottom")}
				</button>
			)}
			<TranscriptScrollbar target={ref} setScrollTop={setScrollTop} onDragStart={beginScrollbarDrag} />
			{rate && pane.view.session?.isStreaming ? <span className="split-pane-rate">{rate}</span> : null}
		</>
	);
});

/**
 * Whether a click in a pane should select it.
 *
 * A click on a control belongs to that control (a tool chip, a link, the close
 * button), and the end of a text drag is not a selection request. Everything
 * else — transcript, header, empty space — selects the pane.
 */
function selectsPane(event: MouseEvent<HTMLElement>): boolean {
	const target = event.target as HTMLElement | null;
	if (target?.closest("button, a, input, textarea, select, summary, [contenteditable='true'], [role='button']")) {
		return false;
	}
	return !window.getSelection()?.toString();
}

/** The extra pane shell: header, body, and the focus/close actions. */
const ExtraPane = memo(function ExtraPane({ path, drag }: { path: string; drag: PaneDrag }) {
	const t = useT();
	// Subscribe only to this cell's pane object so deltas in sibling panes never
	// re-render this column.
	const pane = usePiStore((state) => state.extraPanes.find((entry) => entry.path === path));
	const locale = useUiStore((state) => state.locale);
	const sessions = usePiStore((state) => state.sessions);
	const workspaces = usePiStore((state) => state.workspaces);
	const focusSplitPane = usePiStore((state) => state.focusSplitPane);
	const closeSplitPane = usePiStore((state) => state.closeSplitPane);

	const panePath = pane?.path ?? path;
	const paneStatus = pane?.status;
	const onFocus = useCallback(() => void focusSplitPane(panePath), [focusSplitPane, panePath]);
	const onClose = useCallback(() => closeSplitPane(panePath), [closeSplitPane, panePath]);
	const onSelect = useCallback(
		(event: MouseEvent<HTMLElement>) => {
			if (selectsPane(event)) void focusSplitPane(panePath);
		},
		[focusSplitPane, panePath],
	);
	const title = useMemo(
		() => (pane ? titleOf(pane, sessions, workspaces, locale) : ""),
		[pane, sessions, workspaces, locale],
	);
	const actions = useMemo(
		() =>
			pane ? (
				<SessionHeaderActions
					showStatus={false}
					ready={pane.status === "ready"}
					panePath={panePath}
					beforeAction={async () => {
						await focusSplitPane(pane.path);
						return usePiStore.getState().activePath === pane.path;
					}}
				/>
			) : null,
		// Only status and path affect the actions strip; view deltas must not rebuild it.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[paneStatus, panePath, focusSplitPane],
	);

	if (!pane) return null;
	const tone = pane.status === "error" ? "error" : pane.view.session?.isStreaming ? "live" : undefined;
	return (
		<section className="split-pane" aria-label={title} onClick={onSelect}>
			<PaneHeader
				path={pane.path}
				title={title}
				drag={drag}
				tone={tone}
				status={paneStatusText(t, pane)}
				onFocus={onFocus}
				onClose={onClose}
				actions={actions}
			/>
			<div className="split-pane-body">
				<PaneBody pane={pane} />
			</div>
		</section>
	);
});

/** The split grid: the active column and its panes in their stable cell order. */
export const SplitPanes = memo(function SplitPanes({
	focused = true,
}: {
	/**
	 * Whether the user is still in the main column (see shared/lib/use-main-focus).
	 * It rides down from App rather than being read here, so the tint answers to one
	 * listener, and a pane streaming in the background cannot re-mount a watcher per
	 * cell.
	 */
	focused?: boolean;
}) {
	// Subscribe only to the pane path list, not the full `extraPanes` array: a
	// delta mutating one pane's `view` leaves the path key identical and skips
	// reconciling the grid shell and every sibling pane.
	const extraPathKey = usePiStore((state) => state.extraPanes.map((pane) => pane.path).join("\0"));
	const splitOrder = usePiStore((state) => state.splitOrder);
	const activePath = usePiStore((state) => state.activePath);
	const reorderSplitPanes = usePiStore((state) => state.reorderSplitPanes);
	const [dragging, setDragging] = useState<string | null>(null);
	const [target, setTarget] = useState<{ path: string; after: boolean } | null>(null);

	const onStart = useCallback((event: DragEvent<HTMLElement>, path: string) => {
		if (!event.dataTransfer) return;
		event.dataTransfer.effectAllowed = "move";
		event.dataTransfer.setData(PANE_DRAG_TYPE, path);
		setDragging(path);
	}, []);

	const onOver = useCallback(
		(event: DragEvent<HTMLElement>, path: string) => {
			// Only a pane drag reorders the grid; a session dragged in from the rail
			// belongs to the transcript's own drop target and passes through.
			if (!dragging || dragging === path) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = "move";
			const rect = event.currentTarget.getBoundingClientRect();
			const after = event.clientX > rect.left + rect.width / 2;
			setTarget((current) => (current?.path === path && current.after === after ? current : { path, after }));
		},
		[dragging],
	);

	const onLeave = useCallback((event: DragEvent<HTMLElement>, path: string) => {
		// Moving between the header's own children is not leaving the header.
		if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
		setTarget((current) => (current?.path === path ? null : current));
	}, []);

	const onDrop = useCallback(
		(event: DragEvent<HTMLElement>, path: string) => {
			event.preventDefault();
			const from = dragging ?? event.dataTransfer.getData(PANE_DRAG_TYPE);
			const after = target?.path === path ? target.after : undefined;
			setDragging(null);
			setTarget(null);
			if (from && from !== path) reorderSplitPanes(from, path, after);
		},
		[dragging, target, reorderSplitPanes],
	);

	const onEnd = useCallback(() => {
		setDragging(null);
		setTarget(null);
	}, []);

	// Stable while no drag is in flight, so a turn streaming in one cell does not
	// re-render the memoized columns of the others.
	const drag = useMemo<PaneDrag>(
		() => ({ dragging, target, onStart, onOver, onLeave, onDrop, onEnd }),
		[dragging, target, onStart, onOver, onLeave, onDrop, onEnd],
	);

	const extraPaths = useMemo(() => (extraPathKey ? extraPathKey.split("\0") : []), [extraPathKey]);
	const paths = useMemo(() => splitPaths(activePath, extraPaths, splitOrder), [activePath, extraPaths, splitOrder]);

	if (extraPaths.length === 0) return null;
	return (
		<div className="split-grid" data-panes={paths.length} data-focused={focused ? "true" : "false"}>
			{paths.map((path) => {
				if (path === activePath) {
					return <ActivePane key={path} drag={drag} focused={focused} />;
				}
				return extraPaths.includes(path) ? <ExtraPane key={path} path={path} drag={drag} /> : null;
			})}
		</div>
	);
});
