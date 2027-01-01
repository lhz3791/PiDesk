import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";

import { Composer, KernelAuthDialog, TranscriptView, watchHiddenWindow } from "../features/chat";
import { Notices } from "../features/notifications";
import {
	SessionHeaderActions,
	SessionSearchDialog,
	SessionPreviewHeader,
	SessionPreviewView,
	SessionTouchDrag,
	Sidebar,
	useActiveSessionTitle,
} from "../features/sessions";
import { COMPACT_LAYOUT_QUERY, useCompactLayout } from "../shared/lib/use-compact-layout";
import { isWindowChromePress, useMainFocus } from "../shared/lib/use-main-focus";
import { SplitDropHint, SplitPanes, useSplitDropTarget } from "../features/split";
import { MainViewer } from "../features/viewer";
import { WorkspaceDialog } from "../features/workspace";
import { t } from "../i18n";
import { readOnlySession } from "./session-harness";
import { useUiStore } from "./settings-store";
import { usePiStore } from "./store";
import { Rightbar } from "./Rightbar";
import { isMobileRemote } from "./bridge-mobile";
import { tauriCore } from "./bridge-tauri";
import { watchComposerFocus } from "./standby";
import { Titlebar } from "./Titlebar";
import { useComposerHeight } from "./use-composer-height";

const ExtensionDialog = lazy(() => import("../features/dialogs").then((m) => ({ default: m.ExtensionDialog })));

/**
 * True when an interaction is a new-session action: the keyboard shortcut, or
 * a press inside the rail's new-session buttons (marked `data-new-session` and
 * `data-new-split-session`; the split one replaces the resume the same way).
 */
function pressesNewSession(event: Event): boolean {
	if (event instanceof KeyboardEvent) {
		const meta = event.metaKey || event.ctrlKey;
		return meta && event.key.toLowerCase() === "n";
	}
	const target = event.target as Element | null;
	return Boolean(target?.closest("[data-new-session], [data-new-split-session]"));
}

export default function App() {
	const [searchOpen, setSearchOpen] = useState(false);
	useComposerHeight();
	// One reading of where the user is working for the whole shell: the grid marks
	// the selected pane from it. The region is the main column, not the window —
	// the rails beside it belong to the same window but are not where typing goes,
	// and the window's own focus is not read (a title-bar drag blurs it).
	const mainRef = useRef<HTMLElement | null>(null);
	const locked = usePiStore(readOnlySession);
	const sessionId = usePiStore((state) => (locked ? locked.summary.id : state.session?.sessionId));
	const { inColumn, focusSession } = useMainFocus(mainRef);
	// Compact (phone-width) layout: the rails leave the grid and become drawers,
	// so their open state lives here where the titlebar's two buttons can reach it.
	const [sidebarCollapsed, setSidebarCollapsed] = useState(
		() => typeof window !== "undefined" && window.matchMedia(COMPACT_LAYOUT_QUERY).matches,
	);
	const [rightbarCollapsed, setRightbarCollapsed] = useState(true);
	const compactLayout = useCompactLayout((isCompact) => {
		// The query listener fires when the window crosses the breakpoint. Entering
		// compact folds both rails; leaving it reopens the session rail and leaves
		// the workspace rail folded, which is where the desktop layout starts it.
		setSidebarCollapsed(isCompact);
		if (isCompact) setRightbarCollapsed(true);
	});
	const initializeUi = useUiStore((state) => state.initialize);
	const initialize = usePiStore((state) => state.initialize);
	const openingPath = usePiStore((state) => state.opening?.path);
	const titlePath = usePiStore((state) => state.opening?.path ?? locked?.summary.path ?? state.activePath);
	const title = useActiveSessionTitle(openingPath, locked?.summary);
	const dormant = usePiStore((state) => !locked && state.dormant);
	// A boolean, not the fields: the transcript must yield its place to the
	// inline viewer without App re-rendering on unrelated store writes.
	const viewerOpen = usePiStore(
		(state) => !openingPath && (state.previewPath !== null || state.diffChange !== null || state.commitFile !== null),
	);
	// A primitive, so a pane folding an event does not re-render the whole shell.
	const splitCount = usePiStore((state) => state.extraPanes.length);
	const closeSidebarDrawer = useCallback(() => {
		if (compactLayout) setSidebarCollapsed(true);
	}, [compactLayout]);
	const splitDrop = useSplitDropTarget(closeSidebarDrawer);
	// The archived preview takes the column the same way a viewer does. Its object
	// changes only when a preview is opened, loaded or closed.
	const preview = usePiStore((state) => state.sessionPreview);
	const sessionPreview = openingPath || locked ? null : preview;
	const hasExtensionDialog = usePiStore((state) => state.pendingUi.length > 0);

	useEffect(() => {
		if (tauriCore()) return watchHiddenWindow(document);
	}, []);

	useEffect(() => {
		return window.pi.onRelaunch?.(() => {
			setSearchOpen(false);
			if (compactLayout || isMobileRemote()) {
				setSidebarCollapsed(true);
				setRightbarCollapsed(true);
			}
		});
	}, [compactLayout]);

	useEffect(() => {
		void initializeUi();
		void initialize();
	}, [initializeUi, initialize]);

	const toggleSidebar = () => {
		setSidebarCollapsed(!sidebarCollapsed);
		// The two drawers share the screen; opening one cannot leave the other
		// underneath the same scrim.
		if (compactLayout) setRightbarCollapsed(true);
	};

	const toggleRightbar = () => {
		setRightbarCollapsed(!rightbarCollapsed);
		if (compactLayout) closeSidebarDrawer();
	};

	const closeRightbarDrawer = () => {
		if (compactLayout) setRightbarCollapsed(true);
	};
	const closeDrawers = () => {
		closeSidebarDrawer();
		closeRightbarDrawer();
	};

	useEffect(() => {
		if (!dormant) return;
		if (tauriCore()) return watchComposerFocus(document, () => void usePiStore.getState().wake());
		// The deferred resume boots pi on the first thing the user *does*. Pointer
		// and key presses only: scrolling through the reopened conversation is
		// reading, and must not cost a pi process. The new-session action is the
		// exception: it replaces the resume instead of using it, and a wake would
		// clear `dormant` — greying the pressed button before its click lands, so
		// the first press would do nothing visible.
		const wake = (event: Event) => {
			if (pressesNewSession(event)) return;
			if (isWindowChromePress(event)) return;
			void usePiStore.getState().wake();
		};
		window.addEventListener("pointerdown", wake);
		window.addEventListener("keydown", wake);
		return () => {
			window.removeEventListener("pointerdown", wake);
			window.removeEventListener("keydown", wake);
		};
	}, [dormant]);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			const meta = event.metaKey || event.ctrlKey;
			if (pressesNewSession(event)) {
				event.preventDefault();
				void usePiStore.getState().newSession();
			}
			if (meta && event.key.toLowerCase() === "o") {
				event.preventDefault();
				void usePiStore.getState().openWorkspaceDialog();
			}
			// ⌘/Ctrl + F — the find bar over the transcript. The app owns the
			// scroller, so the browser's own find cannot reach half of what is on
			// screen; this hands the shortcut to the bar instead of the browser.
			if (meta && event.key.toLowerCase() === "f") {
				event.preventDefault();
				usePiStore.getState().openSearch();
			}
			// Cycle PiDesk preferred models (or all available models when empty)
			// across every kernel with the same forward shortcut.
			if (meta && !event.shiftKey && event.key.toLowerCase() === "p") {
				event.preventDefault();
				const store = usePiStore.getState();
				if (store.sessionPreview?.locked) return;
				if (store.runtimeMissing) {
					store.pushNotice("info", t("setup.installFirst"));
					return;
				}
				void store
					.cycleModel()
					.catch((error: unknown) => usePiStore.getState().pushNotice("error", errorMessage(error)));
			}
			// ⌘/Ctrl + 1..9 jumps to an open folder, in switcher order.
			if (meta && !event.shiftKey && /^[1-9]$/.test(event.key)) {
				const key = usePiStore.getState().workspaceOrder[Number(event.key) - 1];
				if (key) {
					event.preventDefault();
					void usePiStore.getState().focusWorkspace(key);
				}
			}
			if (meta && !event.shiftKey && !event.altKey && (event.key === "\\" || event.code === "Backslash")) {
				event.preventDefault();
				setRightbarCollapsed((collapsed) => {
					const next = !collapsed;
					if (!next && window.matchMedia(COMPACT_LAYOUT_QUERY).matches) setSidebarCollapsed(true);
					return next;
				});
			}
			if (meta && event.shiftKey && event.key.toLowerCase() === "backspace") {
				event.preventDefault();
				void usePiStore.getState().deleteSelected();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	return (
		<div className="app" data-tauri={tauriCore() ? "true" : undefined}>
			<Titlebar
				sidebarCollapsed={sidebarCollapsed}
				rightbarCollapsed={rightbarCollapsed}
				toggleSidebar={toggleSidebar}
				toggleRightbar={toggleRightbar}
				onNavigate={closeDrawers}
				onSearch={() => setSearchOpen(true)}
			/>
			{searchOpen ? <SessionSearchDialog onClose={() => setSearchOpen(false)} onNavigate={closeDrawers} /> : null}
			{/* Keep one viewport scrim behind both moving drawers, including while switching sides. */}
			{compactLayout ? (
				<button
					type="button"
					className="drawer-scrim"
					aria-hidden="true"
					tabIndex={-1}
					disabled={sidebarCollapsed && rightbarCollapsed}
					onClick={closeDrawers}
				/>
			) : null}
			<SessionTouchDrag value={compactLayout ? splitDrop.startTouchDrag : null}>
				<Sidebar
					collapsed={sidebarCollapsed}
					onNavigate={(action) => {
						if (action === "open") focusSession();
						closeSidebarDrawer();
					}}
				/>
			</SessionTouchDrag>
			<main className="main" style={{ position: "relative" }} ref={mainRef}>
				{/* The viewer takes the session header's band as its own title row, so the
				    file is read in the full height of the column while it is open. Split view
				    drops the band entirely: each pane header already names its session and
				    carries the active session's actions. */}
				{viewerOpen ? null : sessionPreview ? (
					<SessionPreviewHeader preview={sessionPreview} />
				) : splitCount > 0 ? null : (
					<div className="topbar">
						<div className="topbar-title" key={titlePath}>
							<h1 title={title}>{title}</h1>
							<span className="topbar-subtitle">{openingPath ? null : sessionId?.slice(0, 8)}</span>
						</div>
						{openingPath ? null : <SessionHeaderActions />}
					</div>
				)}

				<div
					className="transcript-area"
					data-viewer={viewerOpen ? "true" : undefined}
					data-preview={sessionPreview || preview?.locked ? "true" : undefined}
					data-split-over={splitDrop.over ? "true" : undefined}
					{...splitDrop.targetProps}
				>
					{/* The inline viewer takes the transcript's place while a file or a
					    comparison is open. The composer stays mounted — its draft and
					    attachments must survive the detour — but the stylesheet hides it. */}
					{viewerOpen ? (
						<MainViewer />
					) : sessionPreview ? (
						<SessionPreviewView preview={sessionPreview} />
					) : splitCount > 0 ? (
						<SplitPanes focused={inColumn} />
					) : (
						<TranscriptView />
					)}
					<Composer />
					<SplitDropHint visible={splitDrop.over} />
				</div>
				<Notices />
				{hasExtensionDialog ? (
					<Suspense fallback={null}>
						<ExtensionDialog />
					</Suspense>
				) : null}
				<WorkspaceDialog />
				<KernelAuthDialog />
			</main>
			<Rightbar collapsed={rightbarCollapsed} onNavigate={closeRightbarDrawer} />
		</div>
	);
}
