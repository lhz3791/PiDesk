import { useMemo } from "react";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { CrossIcon, PanelResizer } from "../../../shared/ui";
import { SettingsMenu } from "../../settings";
import { projectListings } from "../lib/project-tree";
import { ProjectTree } from "./ProjectTree";
import { AddProjectIcon, ArchiveIcon, NewSessionIcon, SelectIcon, ToggleAllIcon } from "./icons";

export function Sidebar({
	collapsed = false,
	onToggleCollapsed,
	onNavigate,
}: {
	collapsed?: boolean;
	onToggleCollapsed?: () => void;
	/** Compact layout: a row's open target closed the drawer it was chosen from. */
	onNavigate?: () => void;
} = {}) {
	const t = useT();
	const sessions = usePiStore((state) => state.sessions);
	const archivedSessions = usePiStore((state) => state.archivedSessions);
	const workspaces = usePiStore((state) => state.workspaces);
	const workspaceOrder = usePiStore((state) => state.workspaceOrder);
	const activeWorkspaceKey = usePiStore((state) => state.activeWorkspaceKey);
	const selection = usePiStore((state) => state.selection);
	const archiveOpen = usePiStore((state) => state.archiveOpen);
	const newSession = usePiStore((state) => state.newSession);
	const openWorkspaceDialog = usePiStore((state) => state.openWorkspaceDialog);
	const beginSelection = usePiStore((state) => state.beginSelection);
	const selectAllSessions = usePiStore((state) => state.selectAllSessions);
	const cancelSelection = usePiStore((state) => state.cancelSelection);
	const openArchive = usePiStore((state) => state.openArchive);
	const closeArchive = usePiStore((state) => state.closeArchive);

	const selecting = selection !== null;
	const selectedCount = selection?.length ?? 0;
	// The count the tree paints, through the same walk the store marks with: the
	// rail holds every open project, so "all" covers all of them at once.
	const selectableCount = useMemo(() => {
		const listings = projectListings({ workspaceOrder, workspaces, activeWorkspaceKey, sessions, archivedSessions });
		if (listings.length === 0) return (archiveOpen ? archivedSessions : sessions).length;
		let total = 0;
		for (const listing of listings) total += (archiveOpen ? listing.archivedSessions : listing.sessions).length;
		return total;
	}, [workspaceOrder, workspaces, activeWorkspaceKey, sessions, archivedSessions, archiveOpen]);
	const allSelected = selectableCount > 0 && selectedCount === selectableCount;
	// The heading names the tree on screen; the archive stays a plain label even
	// when full, because a count there reads as a second list title in the rail.
	const heading = selecting ? t("sidebar.selectSessions") : archiveOpen ? t("sidebar.archived") : t("projects.heading");
	const archiveLabel = t(archiveOpen ? "sidebar.hideArchive" : "sidebar.showArchive");

	return (
		<aside
			className="sidebar"
			data-collapsed={collapsed}
			onClick={(event) => {
				// Only a row's open target is a navigation. Menu, rename and the
				// selection toggle stay in the drawer they were opened from.
				if (event.target instanceof Element && event.target.closest(".session-open")) onNavigate?.();
			}}
		>
			<PanelResizer side="left" />
			<div className="sidebar-clip">
				<div className="sidebar-body" inert={collapsed}>
					<div className="sidebar-shortcuts">
						<button
							className="sidebar-link"
							data-new-session="true"
							onClick={() => {
								if (archiveOpen) closeArchive();
								else if (selecting) cancelSelection();
								void newSession();
								onNavigate?.();
							}}
						>
							<NewSessionIcon />
							{t("project.newSession")}
							<kbd>{t("sidebar.newShortcut")}</kbd>
						</button>
					</div>
					<div className="sidebar-section sessions-head">
						<div className="sidebar-section-head">
							<h2>{heading}</h2>
							<div className="head-actions">
								<button
									className="link-button icon-button archive-button"
									data-active={archiveOpen}
									aria-pressed={archiveOpen}
									aria-label={archiveLabel}
									title={archiveLabel}
									onClick={() => {
										if (archiveOpen) closeArchive();
										else openArchive();
									}}
								>
									<ArchiveIcon />
								</button>
								{selecting ? (
									<>
										<button
											className="link-button icon-button"
											aria-label={allSelected ? t("sidebar.none") : t("sidebar.all")}
											title={allSelected ? t("sidebar.none") : t("sidebar.all")}
											onClick={selectAllSessions}
											disabled={selectableCount === 0}
										>
											<ToggleAllIcon allSelected={allSelected} />
										</button>
										<button
											className="link-button icon-button"
											aria-label={t("sidebar.done")}
											title={t("sidebar.done")}
											onClick={cancelSelection}
										>
											<CrossIcon size={15} />
										</button>
									</>
								) : (
									<>
										<button
											className="link-button icon-button"
											aria-label={t("sidebar.selectSessions")}
											title={t("sidebar.selectSessions")}
											onClick={() => beginSelection()}
											disabled={selectableCount === 0}
										>
											<SelectIcon />
										</button>
										{/* Opening a folder is the rail-level "add" action; sessions are started
										    from the project they belong to, on that folder's row. */}
										<button
											className="link-button icon-button"
											aria-label={t("projects.add")}
											title={t("projects.add")}
											onClick={() => void openWorkspaceDialog()}
										>
											<AddProjectIcon />
										</button>
									</>
								)}
							</div>
						</div>
					</div>

					<div className="sidebar-section sessions-section">
						<ProjectTree />
					</div>

					<div className="sidebar-footer">
						<SettingsMenu />
					</div>
				</div>
			</div>
			{/* Compact layout: the drawer floats over the transcript, so the uncovered
			    part is a tap target that puts it away again. Hidden on desktop by CSS. */}
			{!collapsed ? (
				<button type="button" className="drawer-scrim" aria-hidden="true" tabIndex={-1} onClick={onToggleCollapsed} />
			) : null}
		</aside>
	);
}
