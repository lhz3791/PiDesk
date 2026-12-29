import { memo, useCallback, useEffect, useRef, useState } from "react";

import { harnessDisplayName } from "@shared/domain/harness";

import { usePiStore } from "../../../app/store";
import { openingHarness } from "../../../app/session-harness";
import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { CheckIcon, ChevronDownIcon, FolderIcon, HarnessLogo, PlusIcon } from "../../../shared/ui";
import { BranchChip } from "./BranchChip";

/** Quick kernel switcher sitting immediately to the left of the project selector. */
function HarnessChip() {
	const t = useT();
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, wrapRef, close);

	const harnesses = usePiStore((state) => state.harnesses);
	const activeHarness = usePiStore((state) => state.activeHarness);
	const target = usePiStore(openingHarness);
	const switching = target !== undefined && target !== activeHarness;
	const busy = usePiStore((state) => Boolean(state.session?.isStreaming || state.session?.isCompacting));
	const hasMessages = usePiStore((state) => Boolean(state.session?.messageCount || state.items.length));
	const newSession = usePiStore((state) => state.newSession);

	if (harnesses.length <= 1) return null;
	const name = harnessDisplayName(target ?? activeHarness, harnesses);
	const label = switching ? t("empty.starting", { name }) : name;
	const title = switching
		? label
		: t(busy ? "harness.switchBusy" : hasMessages ? "harness.switchWithHistory" : "harness.switch");

	return (
		<div className="strip-wrap" ref={wrapRef}>
			<button
				type="button"
				className="strip-button"
				data-open={open}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-busy={switching}
				disabled={busy || switching}
				title={title}
				aria-label={title}
				onClick={() => setOpen((value) => !value)}
			>
				<HarnessLogo harness={target ?? activeHarness} size={13} />
				<span className="strip-name">{label}</span>
				<ChevronDownIcon size={11} />
			</button>
			{open ? (
				<div className="strip-menu" data-kind="harness" role="menu" aria-label={t("harness.switch")}>
					{harnesses.map((item) => {
						const current = item.id === activeHarness;
						const outdated = item.missingReason === "node-too-old";
						return (
							<button
								key={item.id}
								type="button"
								className="strip-menu-item"
								role="menuitem"
								disabled={busy || !item.available}
								data-current={current}
								title={
									item.available
										? item.version
										: outdated
											? t("kernel.add.node")
											: item.missingReason === "desktop-binary-only"
												? t("harness.desktopOnly", { name: item.name })
												: t("harness.unavailable")
								}
								onClick={() => {
									close();
									if (!current) void newSession({ force: !hasMessages, harnessId: item.id });
								}}
							>
								<HarnessLogo harness={item.id} size={13} />
								<span className="strip-menu-name">{item.name}</span>
								{current ? (
									<span className="strip-menu-check">
										<CheckIcon size={12} />
									</span>
								) : !item.available ? (
									<span className="strip-menu-meta">
										{outdated
											? t("harness.oldNode")
											: item.missingReason === "desktop-binary-only"
												? t("harness.desktopOnlyShort")
												: t("harness.missingShort")}
									</span>
								) : null}
							</button>
						);
					})}
				</div>
			) : null}
		</div>
	);
}

/** Mounted only while the dropdown is open so workspace session updates do not wake the closed strip. */
function ProjectMenu({ onClose }: { onClose: () => void }) {
	const t = useT();
	const activeKey = usePiStore((state) => state.activeWorkspaceKey);
	const order = usePiStore((state) => state.workspaceOrder);
	const workspaces = usePiStore((state) => state.workspaces);
	const openWorkspace = usePiStore((state) => state.openWorkspace);
	const openWorkspaceDialog = usePiStore((state) => state.openWorkspaceDialog);

	return (
		<div className="strip-menu" role="menu" aria-label={t("project.switch")}>
			{order.map((key) => {
				const entry = workspaces[key];
				if (!entry) return null;
				return (
					<button
						key={key}
						type="button"
						className="strip-menu-item"
						role="menuitem"
						data-current={key === activeKey}
						title={entry.cwd}
						onClick={() => {
							onClose();
							void openWorkspace(entry.cwd);
						}}
					>
						<span className="strip-menu-name">{entry.label}</span>
						{key === activeKey ? <CheckIcon size={12} /> : null}
					</button>
				);
			})}
			<button
				type="button"
				className="strip-menu-item"
				role="menuitem"
				onClick={() => {
					onClose();
					openWorkspaceDialog();
				}}
			>
				<PlusIcon size={12} />
				<span className="strip-menu-name">{t("projects.add")}</span>
			</button>
		</div>
	);
}

/**
 * The composer's context row: the project the prompt runs in, the branch it lands
 * on, and a shortcut for the next chat.
 *
 * It sits on the card above the input rather than inside the box, so naming the
 * folder never shortens the textarea — the box keeps its single clean line. The
 * project doubles as the switcher: a blank session's title is only "New session",
 * and this is what says where it will be written.
 */
export const ProjectStrip = memo(function ProjectStrip() {
	const t = useT();
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, wrapRef, close);

	const cwd = usePiStore((state) => state.cwd);
	const label = usePiStore((state) => state.workspaces[state.activeWorkspaceKey]?.label ?? "");
	const branch = usePiStore((state) => state.gitStatus?.branch);
	const gitUnavailable = usePiStore((state) => state.gitUnavailable);
	const activeHarness = usePiStore((state) => state.activeHarness);
	const harnesses = usePiStore((state) => state.harnesses);
	const newSession = usePiStore((state) => state.newSession);
	const refreshGit = usePiStore((state) => state.refreshGit);

	// The branch comes from the status the git panels share. A folder opened and
	// never touched by a turn has none yet, so ask once per folder instead of
	// leaving the row blank until something else happens to refresh it.
	useEffect(() => {
		if (!branch && !gitUnavailable) void refreshGit();
	}, [branch, gitUnavailable, cwd, refreshGit]);

	if (!label) return null;
	const newSessionLabel = t("project.newSessionWithHarness", { name: harnessDisplayName(activeHarness, harnesses) });

	return (
		<>
			<HarnessChip />
			<div className="strip-wrap" ref={wrapRef}>
				<button
					type="button"
					className="strip-button"
					data-open={open}
					aria-haspopup="menu"
					aria-expanded={open}
					title={t("project.tooltip", { path: cwd })}
					onClick={() => setOpen((value) => !value)}
				>
					<FolderIcon size={12} />
					<span className="strip-name">{label}</span>
					<ChevronDownIcon size={11} />
				</button>
				{open ? <ProjectMenu onClose={close} /> : null}
			</div>
			{branch ? <BranchChip branch={branch} variant="strip" /> : null}
			<button
				type="button"
				className="strip-button strip-action"
				title={newSessionLabel}
				aria-label={newSessionLabel}
				onClick={() => void newSession({ harnessId: activeHarness })}
			>
				<PlusIcon size={13} />
			</button>
		</>
	);
});
