import { useEffect, useId, useMemo, useRef, type KeyboardEvent } from "react";

import { useT } from "../../../i18n";
import { CheckIcon, FolderIcon, ForkIcon, RefreshIcon } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { BranchChip } from "./BranchChip";
import { FilesPanel } from "./FilesPanel";
import { usePanelData } from "./use-panel-data";
import { GitPanel } from "./GitPanel";

const tabs = [
	{ id: "files", label: "sidebar.files", Icon: FolderIcon },
	{ id: "git", label: "sidebar.git", Icon: ForkIcon },
] as const;

export type WorkspaceTab = (typeof tabs)[number]["id"];

interface WorkspacePanelProps {
	tab: WorkspaceTab;
	onTab: (tab: WorkspaceTab) => void;
	visible?: boolean;
}

function GitToolbar() {
	const t = useT();
	const status = usePiStore((state) => state.gitStatus);
	const browsing = usePiStore((state) => state.diffCommit !== null);
	const refreshGit = usePiStore((state) => state.refreshGit);
	const committing = usePiStore((state) => state.gitCommitting);
	const commitChanges = usePiStore((state) => state.commitChanges);
	const hasChanges = Boolean(status?.changes.length);
	const label = t(committing ? "git.committing" : "git.commitPush");

	return (
		<div className="workspace-toolbar">
			{status?.branch ? <BranchChip branch={status.branch} /> : null}
			<div className="head-actions">
				{status && !browsing ? (
					<button
						className="link-button icon-button git-quick-commit"
						aria-label={label}
						disabled={committing || !hasChanges}
						aria-busy={committing}
						title={!committing && !hasChanges ? t("git.commitNoChanges") : label}
						onClick={() => void commitChanges(undefined, true)}
					>
						<CheckIcon size={16} />
					</button>
				) : null}
				<button
					className="link-button icon-button"
					aria-label={t("git.refresh")}
					title={t("git.refresh")}
					onClick={() => void refreshGit()}
				>
					<RefreshIcon size={14} />
				</button>
			</div>
		</div>
	);
}

/** Keep the two trees mounted across tab switches. */
export function WorkspacePanel({ tab, onTab, visible = true }: WorkspacePanelProps) {
	const t = useT();
	const id = useId();
	const indicator = useRef<HTMLSpanElement>(null);
	const gitEpoch = usePiStore((state) => state.gitEpoch);
	const status = usePiStore((state) => state.gitStatus);
	const commits = usePiStore((state) => state.gitCommits);
	const commitsHasMore = usePiStore((state) => state.gitCommitsHasMore);
	const unavailable = usePiStore((state) => state.gitUnavailable);
	const refreshGit = usePiStore((state) => state.refreshGit);
	const lastFocusRefreshRef = useRef(0);

	const git = usePanelData(
		useMemo(
			() => ({ status, commits, hasMoreCommits: commitsHasMore, unavailable }),
			[status, commits, commitsHasMore, unavailable],
		),
		indicator,
	);

	useEffect(() => {
		void refreshGit();
	}, [gitEpoch, refreshGit]);

	useEffect(() => {
		if (!visible) return;
		const onFocus = () => {
			if (document.visibilityState === "hidden") return;
			const now = Date.now();
			if (now - lastFocusRefreshRef.current < 1500) return;
			lastFocusRefreshRef.current = now;
			void refreshGit();
		};
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onFocus);
		return () => {
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onFocus);
		};
	}, [visible, refreshGit]);

	const moveTab = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		const next = {
			ArrowLeft: (index + tabs.length - 1) % tabs.length,
			ArrowRight: (index + 1) % tabs.length,
			Home: 0,
			End: tabs.length - 1,
		}[event.key];
		if (next === undefined) return;
		const target = tabs[next];
		if (!target) return;
		event.preventDefault();
		onTab(target.id);
		document.getElementById(id + target.id)?.focus();
	};

	const panel = (name: WorkspaceTab) => ({
		className: "workspace-body",
		role: "tabpanel",
		id: id + name + "-panel",
		"aria-labelledby": id + name,
		"data-active": tab === name,
		"aria-hidden": tab !== name,
		inert: tab !== name,
	});

	return (
		<div className="sidebar-section workspace-section">
			<div className="sidebar-section-head panel-head">
				<div className="workspace-tabs" data-tab={tab} role="tablist" aria-label={t("sidebar.workspace")}>
					{tabs.map(({ id: name, label, Icon }, index) => (
						<button
							key={name}
							id={id + name}
							className="workspace-tab"
							role="tab"
							aria-controls={id + name + "-panel"}
							aria-selected={tab === name}
							tabIndex={tab === name ? 0 : -1}
							onClick={() => onTab(name)}
							onKeyDown={(event) => moveTab(event, index)}
						>
							<Icon size={15} />
							{t(label)}
						</button>
					))}
					<span className="workspace-indicator" aria-hidden="true" ref={indicator} />
				</div>
			</div>
			<div {...panel("files")}>
				<FilesPanel active={visible} indicator={indicator} />
			</div>
			<div {...panel("git")}>
				<GitToolbar />
				<GitPanel {...git} />
			</div>
		</div>
	);
}
