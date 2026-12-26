/**
 * The rail's session tree: one folder per open project, sessions underneath.
 *
 * A single list ordered by project is what makes several projects readable at
 * once: the active folder keeps its place instead of moving to the top, and a
 * row from any folder can be opened, dragged into a pane or batch-selected. The
 * selection is the tree's, not the folder's, so marking a batch marks the rows
 * the user can see — a project the tree paints has to be markable from it.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";

import { canArchive } from "../../../app/session-harness";
import { useT } from "../../../i18n";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { FolderIcon } from "../../../shared/ui";
import { useActiveSessionTitle } from "../lib/use-session-title";
import { useProjectDrag } from "../lib/use-project-drag";
import { canMutateSessions, projectListings } from "../lib/project-tree";
import { ProjectGroup } from "./ProjectGroup";

export function ProjectTree() {
	const t = useT();
	// The tree is the one place that reads the pin set; the groups take it as a
	// prop so a pin flip recomputes every folder's rows from one store change.
	const pinnedSessions = useUiStore((state) => state.pinnedSessions);
	// Folded folders are stored, not resolved, so a project seen for the first time
	// starts expanded and the choice the user made lasts past a restart.
	const foldedProjects = useUiStore((state) => state.foldedProjects);
	const toggleFoldedProject = useUiStore((state) => state.toggleFoldedProject);
	const workspaceOrder = usePiStore((state) => state.workspaceOrder);
	const workspaces = usePiStore((state) => state.workspaces);
	const activeWorkspaceKey = usePiStore((state) => state.activeWorkspaceKey);
	const sessions = usePiStore((state) => state.sessions);
	const archivedSessions = usePiStore((state) => state.archivedSessions);
	const activePath = usePiStore((state) => state.activePath);
	const opening = usePiStore((state) => state.opening);
	const runningSessions = usePiStore((state) => state.runningSessions);
	const finishedSessions = usePiStore((state) => state.finishedSessions);
	const sessionRates = usePiStore((state) => state.sessionRates);
	const selection = usePiStore((state) => state.selection);
	const archivable = usePiStore((state) => state.selection?.every((path) => canArchive(state, path)) ?? false);
	const archiveOpen = usePiStore((state) => state.archiveOpen);
	const previewPath = usePiStore((state) => state.sessionPreview?.summary.path);
	const deletingSessions = usePiStore((state) => state.deletingSessions);
	const archivingSessions = usePiStore((state) => state.archivingSessions);
	const status = usePiStore((state) => state.status);
	const runtimeMissing = usePiStore((state) => state.runtimeMissing);
	const cancelSelection = usePiStore((state) => state.cancelSelection);
	const selectAllSessions = usePiStore((state) => state.selectAllSessions);
	const deleteSelected = usePiStore((state) => state.deleteSelected);
	const archiveSelected = usePiStore((state) => state.archiveSelected);
	const restoreSelected = usePiStore((state) => state.restoreSelected);
	const refreshWorkspaceSessions = usePiStore((state) => state.refreshWorkspaceSessions);
	const reorderWorkspaces = usePiStore((state) => state.reorderWorkspaces);

	const listings = useMemo(
		() => projectListings({ workspaceOrder, workspaces, activeWorkspaceKey, sessions, archivedSessions }),
		[workspaceOrder, workspaces, activeWorkspaceKey, sessions, archivedSessions],
	);
	const toggleProject = useCallback(
		(key: string) => {
			void toggleFoldedProject(key);
			// Opening a folder is the moment its cached listing is worth re-reading: a
			// background project only refreshes on lifecycle events otherwise.
			if (foldedProjects.includes(key)) {
				const listing = projectListings(usePiStore.getState()).find((entry) => entry.key === key);
				if (listing && listing.sessions.length === 0 && listing.archivedSessions.length === 0) {
					void refreshWorkspaceSessions(key);
				}
			}
		},
		[foldedProjects, refreshWorkspaceSessions, toggleFoldedProject],
	);

	// The open session may have no file yet, so its row is titled from the live
	// transcript exactly like the header. Otherwise the rail would keep saying
	// "New session" until the first turn settles and the file is written.
	const activeTitle = useActiveSessionTitle();

	const selecting = selection !== null;
	const selectedCount = selection?.length ?? 0;
	const selectionLocked = usePiStore(
		(state) => !!state.sessionPreview?.locked && !!state.selection?.includes(state.sessionPreview.summary.path),
	);
	const treeRef = useRef<HTMLDivElement | null>(null);
	const ghostRef = useRef<HTMLDivElement | null>(null);
	const drag = useProjectDrag(treeRef, ghostRef, workspaceOrder, reorderWorkspaces, selecting);
	const ghostListing = drag.ghost ? listings.find((entry) => entry.key === drag.ghost?.key) : undefined;
	const ready = canMutateSessions({ status, runtimeMissing, deletingSessions, archivingSessions });

	// Keyboard: Esc leaves selection, Cmd/Ctrl+A selects all, Delete removes immediately.
	useEffect(() => {
		if (!selecting) return;
		const onKeyDown = (event: KeyboardEvent) => {
			// Keys typed into an input are text editing, not list commands: the
			// composer and the rename field stay usable while selection mode is on,
			// and Backspace there must never delete the marked sessions.
			const target = event.target as HTMLElement | null;
			if (target && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
				return;
			}
			const meta = event.metaKey || event.ctrlKey;
			if (event.key === "Escape") {
				event.preventDefault();
				cancelSelection();
				return;
			}
			if (meta && event.key.toLowerCase() === "a") {
				event.preventDefault();
				selectAllSessions();
				return;
			}
			if ((event.key === "Delete" || event.key === "Backspace") && selectedCount > 0) {
				event.preventDefault();
				void deleteSelected();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [selecting, selectedCount, cancelSelection, selectAllSessions, deleteSelected]);

	return (
		<>
			<div
				ref={treeRef}
				className="session-list project-tree"
				data-selecting={selecting}
				data-reordering={drag.dragging ? "true" : undefined}
			>
				{listings.map((listing) => (
					<ProjectGroup
						key={listing.key}
						listing={listing}
						activePath={activePath}
						openingPath={opening?.path}
						activeTitle={activeTitle}
						running={runningSessions}
						finished={finishedSessions}
						rates={sessionRates}
						// Marking is tree-wide: every folder paints the same selection, so a batch
						// marks and shows the rows of every open project, not only the one on
						// screen. The selection bar below the tree acts on all of them.
						selection={selection}
						selecting={selecting}
						archiveOpen={archiveOpen}
						previewPath={previewPath}
						ready={ready}
						expanded={!foldedProjects.includes(listing.key)}
						onToggleExpanded={toggleProject}
						canClose={workspaceOrder.length > 1}
						pinnedSessions={pinnedSessions}
						drag={drag}
					/>
				))}
			</div>

			{selecting ? (
				<div className="selection-bar">
					<span className="selection-count">
						{selectedCount === 0 ? t("sidebar.nothingSelected") : t("sidebar.selectedCount", { count: selectedCount })}
					</span>
					<div className="selection-actions">
						{archiveOpen ? (
							<button
								className="secondary-button"
								disabled={!ready || selectedCount === 0}
								onClick={() => void restoreSelected()}
							>
								{archivingSessions ? t("sidebar.restoring") : t("sidebar.restore")}
							</button>
						) : (
							<button
								className="secondary-button"
								disabled={!ready || !archivable || selectedCount === 0}
								onClick={() => void archiveSelected()}
							>
								{archivingSessions ? t("sidebar.archiving") : t("sidebar.archive")}
							</button>
						)}
						<button
							className="danger-button"
							disabled={!ready || selectionLocked || selectedCount === 0}
							onClick={() => void deleteSelected()}
						>
							{deletingSessions ? t("sidebar.deleting") : t("sidebar.delete")}
						</button>
					</div>
				</div>
			) : null}
			{ghostListing && drag.ghost && typeof document !== "undefined"
				? createPortal(
						<div
							ref={ghostRef}
							className="project-drag-ghost"
							aria-hidden="true"
							style={{
								width: `${drag.ghost.width}px`,
								height: `${drag.ghost.height}px`,
								transform: `translate3d(${drag.ghost.x}px, ${drag.ghost.y}px, 0)`,
							}}
						>
							<FolderIcon size={17} open={!foldedProjects.includes(ghostListing.key)} />
							<span className="project-name">{ghostListing.label}</span>
						</div>,
						document.body,
					)
				: null}
		</>
	);
}
