import { memo, useCallback, useMemo, useState } from "react";

import { useT } from "../../../i18n";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { CrossIcon, FolderIcon } from "../../../shared/ui";
import { rateTone } from "../../chat";
import { sessionFamilyRows, splitVisibleRows } from "../lib/session-groups";
import { sessionTitle } from "../lib/session-title";
import type { ProjectListing } from "../lib/project-tree";
import type { ProjectDrag } from "../lib/use-project-drag";
import { ArchivedSessionRow, LiveSessionRow } from "./SessionRow";
import { NewSessionIcon, NewSplitSessionIcon } from "./icons";

interface ProjectGroupProps {
	listing: ProjectListing;
	activePath?: string;
	openingPath?: string;
	activeTitle: string;
	running: Record<string, boolean>;
	finished: Record<string, boolean>;
	rates: Record<string, number>;
	selection: string[] | null;
	selecting: boolean;
	archiveOpen: boolean;
	previewPath?: string;
	ready: boolean;
	expanded: boolean;
	onToggleExpanded: (key: string) => void;
	canClose: boolean;
	/** Session paths pinned to the top of their folder; the tree reads the store once. */
	pinnedSessions?: string[];
	/** Shared drag controller for reordering open projects in the rail. */
	drag?: ProjectDrag;
}

/** Shared default so an absent prop keeps the rows memo keyed on one array. */
const NO_PINS: string[] = [];

export const ProjectGroup = memo(function ProjectGroup({
	listing,
	activePath,
	openingPath,
	activeTitle,
	running,
	finished,
	rates,
	selection,
	selecting,
	archiveOpen,
	previewPath,
	ready,
	expanded,
	onToggleExpanded,
	canClose,
	pinnedSessions = NO_PINS,
	drag,
}: ProjectGroupProps) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const newSession = usePiStore((state) => state.newSession);
	const newSplitSession = usePiStore((state) => state.newSplitSession);
	const closeWorkspace = usePiStore((state) => state.closeWorkspace);
	const [renaming, setRenaming] = useState<string | null>(null);
	const stopRenaming = useCallback(() => setRenaming(null), []);
	// The fold animates a grid row from 1fr to 0fr, so the body stays mounted and
	// clipped while it moves. Outside that moment the clip is off: a row menu hangs
	// below its row and must be able to paint over the rows after it.
	const [animating, setAnimating] = useState(false);
	const toggleExpanded = () => {
		if (drag?.consumeSuppressedClick()) return;
		setAnimating(true);
		onToggleExpanded(listing.key);
	};

	const source = archiveOpen ? listing.archivedSessions : listing.sessions;
	// Family nesting runs over the whole list; the key is the listing array, which
	// only changes when a refresh replaces it, not on every streamed delta. Pinned
	// families lift above the recency order.
	const rows = useMemo(() => sessionFamilyRows(source, pinnedSessions), [source, pinnedSessions]);
	const count = source.length;
	// Long lists fold after the first few families and stay folded until expanded;
	// the open session is never among the hidden rows.
	const selectedPath = openingPath ?? previewPath ?? activePath;
	const visible = useMemo(() => splitVisibleRows(rows, selectedPath), [rows, selectedPath]);
	const [showAll, setShowAll] = useState(false);
	const unfolded = selecting || expanded;
	const displayed = showAll || selecting ? rows : visible.rows;
	const canReorder = Boolean(drag?.enabled) && !selecting;
	const dragging = drag?.dragging === listing.key;
	const dropping = drag?.target?.key === listing.key ? (drag.target.after ? "after" : "before") : undefined;

	return (
		<div
			className="project-group"
			data-project-key={listing.key}
			data-active={listing.active}
			data-expanded={unfolded}
			data-dragging={dragging ? "true" : undefined}
			data-drop={dropping}
		>
			<div
				className="project-head"
				data-reorderable={canReorder ? "true" : undefined}
				onPointerDown={canReorder && drag ? (event) => drag.onPointerDown(event, listing.key) : undefined}
			>
				<button
					className="project-toggle"
					disabled={selecting}
					aria-expanded={unfolded}
					title={
						selecting ? listing.cwd : `${listing.cwd}\n${unfolded ? t("projects.collapse") : t("projects.expand")}`
					}
					onClick={toggleExpanded}
				>
					<FolderIcon size={17} open={unfolded} />
					<span className="project-name">{listing.label}</span>
				</button>
				<div className="project-actions">
					{/* The press also replaces the dormant resume, so App skips the wake it
					    would start from the same pointerdown. */}
					<button
						className="project-action"
						data-new-session="true"
						aria-label={t("projects.newSession", { name: listing.label })}
						title={t("projects.newSession", { name: listing.label })}
						onClick={() => void newSession({ cwd: listing.cwd })}
					>
						<NewSessionIcon />
					</button>
					{/* Starting the new session in split view keeps the one on screen
					    beside it: the same press, with the previous column moved into a pane. */}
					<button
						className="project-action"
						data-new-split-session="true"
						aria-label={t("projects.newSplitSession", { name: listing.label })}
						title={t("projects.newSplitSession", { name: listing.label })}
						onClick={() => void newSplitSession(listing.cwd)}
					>
						<NewSplitSessionIcon />
					</button>
					{canClose ? (
						<button
							className="project-action"
							aria-label={t("projects.close", { name: listing.label })}
							title={t("projects.close", { name: listing.label })}
							onClick={() => void closeWorkspace(listing.key)}
						>
							<CrossIcon size={15} />
						</button>
					) : null}
				</div>
			</div>

			<div
				className="project-fold-region"
				data-expanded={unfolded}
				data-animating={animating}
				onTransitionEnd={(event) => {
					// Only the height transition ends on this element; colour transitions
					// inside the rows bubble up from descendants.
					if (event.target === event.currentTarget) setAnimating(false);
				}}
			>
				<div className="project-body" inert={!unfolded}>
					{count === 0 ? (
						<div className="hint project-empty">{t(archiveOpen ? "sidebar.emptyArchived" : "sidebar.empty")}</div>
					) : null}
					{displayed.map((row) => {
						const entry = row.session;
						const parentTitle = row.parent ? sessionTitle(row.parent, locale) : undefined;
						const title = activePath === entry.path ? activeTitle : sessionTitle(entry, locale);
						if (archiveOpen) {
							return (
								<ArchivedSessionRow
									key={entry.path}
									entry={entry}
									title={title}
									depth={row.depth}
									parentTitle={parentTitle}
									previewed={previewPath === entry.path}
									selecting={selecting}
									selected={selection?.includes(entry.path) ?? false}
									ready={ready}
								/>
							);
						}
						const isActive = selectedPath === entry.path;
						const isRunning = Boolean(running[entry.path]);
						// The open session's own completion is visible in the transcript, so
						// its mark only ever reports work in progress.
						const settled = !isRunning && !isActive && Boolean(finished[entry.path]);
						const dot = isRunning ? "running" : settled ? "finished" : null;
						// Same bands as the throughput reading, so a row's colour says how
						// fast that session is generating, not merely that it is busy.
						const tone = dot === "running" ? rateTone(rates[entry.path]) : undefined;
						const markLabel = dot ? t(dot === "running" ? "sidebar.running" : "sidebar.finished") : undefined;
						return (
							<LiveSessionRow
								key={entry.path}
								entry={entry}
								projectKey={listing.key}
								cwd={listing.cwd}
								title={title}
								depth={row.depth}
								parentTitle={parentTitle}
								isActive={isActive}
								pinned={pinnedSessions.includes(entry.path)}
								markState={dot ?? undefined}
								markTone={tone}
								markLabel={markLabel}
								selecting={selecting}
								selected={selection?.includes(entry.path) ?? false}
								renaming={renaming === entry.path}
								ready={ready}
								onRenameStart={setRenaming}
								onRenameEnd={stopRenaming}
							/>
						);
					})}
					{visible.hiddenCount > 0 && !selecting ? (
						<button className="session-more" data-open={showAll} onClick={() => setShowAll((value) => !value)}>
							{showAll ? t("projects.showLess") : t("projects.showMore", { count: visible.hiddenCount })}
						</button>
					) : null}
				</div>
			</div>
		</div>
	);
});
