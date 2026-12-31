import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
	EMPTY_NAVIGATION,
	recordVisit,
	sessionTargets,
	sessionTitle,
	type SessionTarget,
	type SessionVisit,
} from "../features/sessions/model";
import { keyForCwd } from "../features/workspace/model";
import { useT } from "../i18n";
import { ArrowLeftIcon, ArrowRightIcon, PanelIcon, RefreshIcon, SearchIcon } from "../shared/ui";
import { tauriCore } from "./bridge-tauri";
import { useUiStore } from "./settings-store";
import type { PiStore } from "./store-types";
import { usePiStore } from "./store";
import { canRestartAgent } from "./restart-agent";
import { WindowControls } from "./WindowControls";

function viewedPath(state: PiStore) {
	if (state.sessionPreview?.readOnly) return state.sessionPreview.summary.path;
	return state.activePath === state.blankSessionPath ? undefined : state.activePath;
}

function currentVisit(state: PiStore): SessionVisit | undefined {
	const path = viewedPath(state);
	// A locked session can be previewed without switching the active project.
	const preview = state.sessionPreview;
	const workspace = preview?.readOnly
		? (keyForCwd(state.workspaces, preview.summary.cwd) ?? state.activeWorkspaceKey)
		: state.activeWorkspaceKey;
	return path && workspace ? { workspace, path } : undefined;
}

function SessionNavigation({ onNavigate }: { onNavigate: () => void }) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const [history, setHistory] = useState(() => recordVisit(EMPTY_NAVIGATION, currentVisit(usePiStore.getState())));
	const requested = useRef<SessionVisit | undefined>(undefined);
	const opening = usePiStore((state) => state.opening !== null);
	const source = usePiStore(
		useShallow((state) => ({
			workspaces: state.workspaces,
			workspaceOrder: state.workspaceOrder,
			activeWorkspaceKey: state.activeWorkspaceKey,
			blankSessionPath: state.blankSessionPath,
			sessions: state.sessions,
			archivedSessions: state.archivedSessions,
			runningSessions: state.runningSessions,
			finishedSessions: state.finishedSessions,
		})),
	);
	const targets = useMemo(() => sessionTargets(history, source), [history, source]);
	const { priority, back, forward } = targets;

	useEffect(
		() =>
			usePiStore.subscribe((state, previous) => {
				if (state.bootstrap !== previous.bootstrap && !state.activePath) {
					requested.current = undefined;
					setHistory(EMPTY_NAVIGATION);
					return;
				}
				if (viewedPath(state) === viewedPath(previous) && state.activeWorkspaceKey === previous.activeWorkspaceKey)
					return;
				const current = currentVisit(state);
				const target = requested.current;
				requested.current = undefined;
				setHistory((history) => recordVisit(history, current, target));
			}),
		[],
	);

	const previous = t(`window.previous.${priority}`);
	const next = t(`window.next.${priority}`);
	const hint = (label: string, target?: SessionTarget) =>
		!opening && target ? `${label}\n${target.label} · ${sessionTitle(target.row, locale)}` : undefined;
	const navigate = async (direction: "back" | "forward") => {
		const state = usePiStore.getState();
		if (state.opening) return;
		// A listing refresh may have removed or reserved the target since the last paint.
		const latest = sessionTargets(history, state);
		const visit = latest[direction];
		const shown = targets[direction];
		if (!visit || visit.path !== shown?.path || visit.workspace !== shown.workspace) return;
		requested.current = latest.priority === "read" ? visit : undefined;
		onNavigate();
		try {
			if (state.sessionPreview && state.activeWorkspaceKey === visit.workspace && state.activePath === visit.path)
				state.closeSessionPreview();
			else await state.openWorkspaceSession(visit.workspace, visit.path);
		} finally {
			if (requested.current === visit) requested.current = undefined;
		}
	};

	return (
		<>
			<button
				type="button"
				className="titlebar-button"
				title={hint(previous, back)}
				aria-label={previous}
				disabled={!back || opening}
				onClick={() => void navigate("back")}
			>
				<ArrowLeftIcon size={16} />
			</button>
			<button
				type="button"
				className="titlebar-button"
				title={hint(next, forward)}
				aria-label={next}
				disabled={!forward || opening}
				onClick={() => void navigate("forward")}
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
					title={`${rightLabel} (${t("window.workspaceShortcut")})`}
					onClick={toggleRightbar}
				>
					<PanelIcon side="right" open={!rightbarCollapsed} />
				</button>
			</div>
			<WindowControls />
		</div>
	);
}
