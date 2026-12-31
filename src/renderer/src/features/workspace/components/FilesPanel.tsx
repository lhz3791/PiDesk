import { memo, type RefObject, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { FileEntry, FileListing } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { DisclosureIcon, FileGlyph, FolderIcon, Icon, RefreshIcon } from "../../../shared/ui";
import { lastPathSegment } from "../../../shared/lib/path";
import { startFileDrag } from "../../../shared/lib/file-drag";
import { TreeRows } from "./TreeRows";
import { usePanelData } from "./use-panel-data";
import { usePiStore } from "../../../app/store";

/**
 * The workspace panel's files tab: a lazy file tree of the open workspace.
 *
 * Listings are fetched one directory at a time, so a large workspace costs a
 * readdir only for what the user actually opens. The workspace panel is keyed
 * by the workspace path in the sidebar, which resets expansion state on a
 * switch; the store's `gitEpoch` is what brings the visible folders back in
 * step after pi (or the user) changed files on disk.
 *
 * Clicking a file opens it in the main area's viewer (the store's
 * `previewPath`), not a popup — the transcript gives its place to the preview.
 * A second click on the same file closes it again, and a folder row only ever
 * expands: its `aria-expanded` is that open/closed state, so it never borrows
 * the selected look that a file row's `data-open` carries.
 *
 * A file row is also a drag source: dropping it on the composer attaches it to
 * the draft as a reference, which is how a prompt can name a file without the
 * user typing its path.
 */
export const FilesPanel = memo(function FilesPanel({
	active = true,
	indicator,
}: {
	active?: boolean;
	indicator?: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	const cwd = usePiStore((state) => state.cwd);
	const gitEpoch = usePiStore((state) => state.gitEpoch);
	const previewPath = usePiStore((state) => state.previewPath);
	const openPreview = usePiStore((state) => state.openPreview);
	const [loaded, setListings] = useState<Record<string, FileListing>>({});
	const listings = usePanelData(loaded, indicator);
	const [manual, setManual] = useState(0);
	const [failed, setFailed] = useState(false);
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

	// The refresh effect must not depend on `expanded`: reading it through a ref
	// keeps one fetch per settle instead of one per toggle.
	const expandedRef = useRef(expanded);
	const cwdRef = useRef(cwd);
	const mountedRef = useRef(true);
	const inFlightRef = useRef<Set<string>>(new Set());
	const lastSyncedRef = useRef<{ cwd: string; gitEpoch: number; manual: number } | null>(null);
	const lastFocusRefreshRef = useRef(0);
	useEffect(() => {
		expandedRef.current = expanded;
	}, [expanded]);
	useEffect(() => {
		cwdRef.current = cwd;
		inFlightRef.current.clear();
	}, [cwd]);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);
	useEffect(() => {
		if (!active) return;
		const onFocus = () => {
			if (document.visibilityState === "hidden") return;
			const now = Date.now();
			if (now - lastFocusRefreshRef.current < 1500) return;
			lastFocusRefreshRef.current = now;
			setManual((value) => value + 1);
		};
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onFocus);
		return () => {
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onFocus);
		};
	}, [active]);

	// Preload both tabs while the sidebar is open. When the sidebar is hidden,
	// `lastSyncedRef` stays behind so switching back refreshes once on demand.
	useEffect(() => {
		if (!active) return;
		const synced = lastSyncedRef.current;
		if (synced && synced.cwd === cwd && synced.gitEpoch === gitEpoch && synced.manual === manual) return;
		let cancelled = false;
		// "" is the workspace root, matching the key listings are stored under.
		const targets = ["", ...expandedRef.current];
		void Promise.all(targets.map((dir) => window.pi.listFiles(cwd, dir || undefined).catch(() => null))).then(
			(results) => {
				if (cancelled) return;
				lastSyncedRef.current = { cwd, gitEpoch, manual };
				setFailed(!results[0]);
				const next: Record<string, FileListing> = {};
				for (const [index, dir] of targets.entries()) {
					const listing = results[index];
					if (listing) next[dir] = listing;
				}
				// A folder opened during the refresh may have finished loading first.
				const requested = new Set(targets);
				const added = [...expandedRef.current].filter((path) => !requested.has(path));
				setListings((prev) => {
					const merged = { ...next };
					for (const path of added) {
						if (prev[path]) merged[path] = prev[path];
					}
					return merged;
				});
			},
			() => undefined,
		);
		return () => {
			cancelled = true;
		};
	}, [active, cwd, gitEpoch, manual]);

	const toggleDir = (entry: FileEntry) => {
		setExpanded((prev) => {
			const next = new Set(prev);
			if (next.has(entry.path)) next.delete(entry.path);
			else next.add(entry.path);
			return next;
		});
		if (!listings[entry.path] && !inFlightRef.current.has(entry.path)) {
			const targetCwd = cwd;
			inFlightRef.current.add(entry.path);
			void window.pi
				.listFiles(targetCwd, entry.path)
				.then(
					(listing) => {
						if (!mountedRef.current || cwdRef.current !== targetCwd) return;
						setListings((prev) => ({ ...prev, [entry.path]: listing }));
					},
					() => undefined,
				)
				.finally(() => {
					inFlightRef.current.delete(entry.path);
				});
		}
	};

	const root = listings[""];
	const rows = useMemo(() => {
		const visible: { entry: FileEntry; depth: number }[] = [];
		const walk = (dir: string | undefined, depth: number) => {
			const listing = listings[dir ?? ""];
			if (!listing) return;
			for (const entry of listing.entries) {
				visible.push({ entry, depth });
				if (entry.isDirectory && expanded.has(entry.path)) walk(entry.path, depth + 1);
			}
		};
		walk(undefined, 0);
		return visible;
	}, [listings, expanded]);

	return (
		<>
			<div className="workspace-toolbar">
				<span className="file-root" title={cwd}>
					{lastPathSegment(cwd) || t("sidebar.workspace")}
				</span>
				<div className="head-actions">
					<button
						className="link-button icon-button"
						title={t("files.collapseAll")}
						aria-label={t("files.collapseAll")}
						disabled={!expanded.size}
						onClick={() => setExpanded(new Set())}
					>
						<Icon size={15}>
							<path d="M8 3h11a2 2 0 0 1 2 2v11" />
							<rect x="3" y="7" width="14" height="14" rx="2" />
							<path d="M7 14h6" />
						</Icon>
					</button>
					<button
						className="link-button icon-button"
						title={t("files.refresh")}
						aria-label={t("files.refresh")}
						onClick={() => setManual((value) => value + 1)}
					>
						<RefreshIcon size={14} />
					</button>
				</div>
			</div>
			<div className="file-tree">
				{!root || root.entries.length === 0 ? (
					<div className="hint file-tree-hint">
						{t(failed ? "files.failed" : !root && cwd ? "files.loading" : "files.empty")}
					</div>
				) : null}
				<TreeRows rows={rows}>
					{({ entry, depth }) =>
						entry.isDirectory ? (
							<button
								key={entry.path}
								className="file-row"
								aria-expanded={expanded.has(entry.path)}
								title={entry.path}
								style={{ paddingLeft: 6 + Math.min(depth, 6) * 12 }}
								onClick={() => toggleDir(entry)}
							>
								<DisclosureIcon expanded={expanded.has(entry.path)} />
								<FolderIcon size={15} open={expanded.has(entry.path)} />
								<span className="file-row-name">{entry.name}</span>
							</button>
						) : (
							<button
								key={entry.path}
								className="file-row"
								data-open={previewPath === entry.path}
								draggable
								title={entry.path}
								style={{ paddingLeft: 6 + Math.min(depth, 6) * 12 }}
								onDragStart={(event: DragEvent<HTMLElement>) => startFileDrag(event, entry.path)}
								onClick={() => openPreview(entry.path)}
							>
								<FileGlyph size={15} />
								<span className="file-row-name">{entry.name}</span>
							</button>
						)
					}
				</TreeRows>
				{root?.truncated ? <div className="hint file-tree-hint">{t("files.truncated")}</div> : null}
			</div>
		</>
	);
});
