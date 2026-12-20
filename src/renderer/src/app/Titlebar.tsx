import { useEffect, useRef, useState } from "react";

import { adjacentVisit, EMPTY_NAVIGATION, recordVisit, type SessionVisit } from "../features/sessions/model";
import { useT } from "../i18n";
import { ArrowLeftIcon, ArrowRightIcon, PanelIcon, RefreshIcon, SearchIcon } from "../shared/ui";
import { tauriCore } from "./bridge-tauri";
import { usePiStore } from "./store";
import { canRestartAgent } from "./restart-agent";
import { WindowControls } from "./WindowControls";

function SessionNavigation({ onNavigate }: { onNavigate: () => void }) {
	const t = useT();
	const [history, setHistory] = useState(() => {
		const { activeWorkspaceKey: workspace, activePath: path } = usePiStore.getState();
		return path && workspace ? recordVisit(EMPTY_NAVIGATION, { workspace, path }) : EMPTY_NAVIGATION;
	});
	const requested = useRef<SessionVisit | undefined>(undefined);
	const opening = usePiStore((state) => state.opening !== null);
	const workspaces = usePiStore((state) => state.workspaces);
	const active = usePiStore((state) => state.activeWorkspaceKey);
	const sessions = usePiStore((state) => state.sessions);
	const blank = usePiStore((state) => state.blankSessionPath);

	useEffect(
		() =>
			usePiStore.subscribe((state, previous) => {
				const { activeWorkspaceKey: workspace, activePath: path } = state;
				if (!path || !workspace || (path === previous.activePath && workspace === previous.activeWorkspaceKey)) return;
				const target = requested.current;
				requested.current = undefined;
				setHistory((history) => recordVisit(history, { workspace, path }, target));
			}),
		[],
	);

	// Don't revive a deleted session or reopen a workspace the user closed.
	const available = ({ workspace, path }: SessionVisit) => {
		const view = workspaces[workspace];
		if (!view) return false;
		const rows = active === workspace ? sessions : view.sessions;
		const reserved = active === workspace ? blank : view.blankSessionPath;
		return path === reserved || rows.some((row) => row.path === path);
	};
	const back = adjacentVisit(history, -1, available);
	const forward = adjacentVisit(history, 1, available);
	const navigate = async (visit?: SessionVisit) => {
		if (!visit || opening) return;
		requested.current = visit;
		onNavigate();
		try {
			await usePiStore.getState().openWorkspaceSession(visit.workspace, visit.path);
		} finally {
			if (requested.current === visit) requested.current = undefined;
		}
	};

	return (
		<>
			<button
				type="button"
				className="titlebar-button"
				title={t("window.back")}
				aria-label={t("window.back")}
				disabled={!back || opening}
				onClick={() => void navigate(back)}
			>
				<ArrowLeftIcon size={16} />
			</button>
			<button
				type="button"
				className="titlebar-button"
				title={t("window.forward")}
				aria-label={t("window.forward")}
				disabled={!forward || opening}
				onClick={() => void navigate(forward)}
			>
				<ArrowRightIcon size={16} />
			</button>
		</>
	);
}

function RestartAgentButton() {
	const t = useT();
	const enabled = usePiStore(canRestartAgent);
	const restartAgent = usePiStore((state) => state.restartAgent);
	const missing = usePiStore((state) => state.runtimeMissing);
	if (missing) return null;
	return (
		<button
			type="button"
			className="titlebar-button"
			aria-label={t("window.restartAgent")}
			title={t(enabled ? "window.restartAgent" : "window.restartAgentBusy")}
			disabled={!enabled}
			onClick={() => void restartAgent()}
		>
			<RefreshIcon />
		</button>
	);
}

interface TitlebarProps {
	sidebarCollapsed: boolean;
	rightbarCollapsed: boolean;
	toggleSidebar: () => void;
	toggleRightbar: () => void;
	onSearch: () => void;
	onNavigate: () => void;
}

export function Titlebar({
	sidebarCollapsed,
	rightbarCollapsed,
	toggleSidebar,
	toggleRightbar,
	onSearch,
	onNavigate,
}: TitlebarProps) {
	const t = useT();
	const selecting = usePiStore((state) => state.selection !== null);
	const leftLabel = t(sidebarCollapsed ? "window.showSidebar" : "window.hideSidebar");
	const rightLabel = t(rightbarCollapsed ? "window.showWorkspace" : "window.hideWorkspace");
	return (
		<div className="titlebar" data-tauri-drag-region={tauriCore() ? "deep" : undefined}>
			<svg className="titlebar-logo" viewBox="10 12 80 80" aria-hidden="true">
				<path d="M22 39 Q26 31 36 31 H77 M41 32 L37 56 Q35 67 29 72 M63 32 L59 55" />
				<path d="M56 72 H74" stroke="var(--accent)" />
			</svg>
			<div className="titlebar-actions" data-tauri-drag-region="false">
				<button
					type="button"
					className="titlebar-button"
					aria-expanded={!sidebarCollapsed}
					aria-label={leftLabel}
					title={leftLabel}
					onClick={toggleSidebar}
				>
					<PanelIcon side="left" open={!sidebarCollapsed} />
				</button>
				<SessionNavigation onNavigate={onNavigate} />
				<button
					type="button"
					className="titlebar-button"
					disabled={selecting}
					title={t("sidebar.search")}
					aria-label={t("sidebar.search")}
					aria-haspopup="dialog"
					onClick={onSearch}
				>
					<SearchIcon size={16} />
				</button>
			</div>
			<div className="titlebar-actions titlebar-end" data-tauri-drag-region="false">
				<RestartAgentButton />
				<button
					type="button"
					className="titlebar-button"
					aria-expanded={!rightbarCollapsed}
					aria-label={rightLabel}
					title={rightLabel}
					onClick={toggleRightbar}
				>
					<PanelIcon side="right" open={!rightbarCollapsed} />
				</button>
			</div>
			<WindowControls />
		</div>
	);
}
