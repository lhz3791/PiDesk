import { useState } from "react";

import { PanelResizer } from "../shared/ui";
import { usePiStore } from "./store";
import { WorkspacePanel, type WorkspaceTab } from "../features/workspace";

/** Keep the tab outside the keyed panel so a project switch preserves it. */
export function Rightbar({
	collapsed = true,
	onToggleCollapsed,
	onNavigate,
}: {
	collapsed?: boolean;
	onToggleCollapsed?: () => void;
	/** Compact layout: opening a file or a diff closed the drawer it was chosen from. */
	onNavigate?: () => void;
} = {}) {
	const cwd = usePiStore((state) => state.cwd);
	const [tab, setTab] = useState<WorkspaceTab>("files");

	return (
		<aside
			className="rightbar"
			data-collapsed={collapsed}
			onClick={(event) => {
				// A leaf row opens the viewer; a directory row only expands in place,
				// so the drawer has to stay for the next click.
				if (!(event.target instanceof Element)) return;
				const opensViewer =
					event.target.closest(".file-row[data-open]") || event.target.closest(".git-row:not(.git-dir)");
				if (opensViewer) onNavigate?.();
			}}
		>
			<PanelResizer side="right" />
			<div className="rightbar-clip">
				<div className="rightbar-body" inert={collapsed}>
					<div key={cwd} className="workspace-mount">
						<WorkspacePanel tab={tab} onTab={setTab} visible={!collapsed} />
					</div>
				</div>
			</div>
			{/* Compact layout: tapping the uncovered part of the screen closes the
			    drawer. Hidden on desktop by CSS. */}
			{!collapsed ? (
				<button type="button" className="drawer-scrim" aria-hidden="true" tabIndex={-1} onClick={onToggleCollapsed} />
			) : null}
		</aside>
	);
}
