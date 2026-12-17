import { useEffect, useRef, useState } from "react";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { ChevronDownIcon, ForkIcon } from "../../../shared/ui";

/**
 * The git tab's branch chip, which doubles as the switcher: clicking it lists
 * the repository's local branches and checks one out.
 *
 * The menu is a small popover anchored under the chip rather than a dialog —
 * a branch choice is one click away from the tree it rearranges. Checkout
 * failures (uncommitted changes, the branch held by another worktree) come
 * back as data and stay inside the menu, next to where the click happened.
 *
 * Two shapes: the git panel's compact mono pill ("chip"), and the composer
 * strip's plain button ("strip"), which is the project chip's own shape so the
 * two dropdowns on that row do not look like widgets from different apps.
 */
export function BranchChip({ branch, variant = "chip" }: { branch: string; variant?: "chip" | "strip" }) {
	const strip = variant === "strip";
	const t = useT();
	const cwd = usePiStore((state) => state.cwd);
	const branchSwitched = usePiStore((state) => state.branchSwitched);
	const [open, setOpen] = useState(false);
	const [branches, setBranches] = useState<string[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const wrapRef = useRef<HTMLDivElement>(null);

	// A fresh list on every open: branches created in a terminal since the
	// last look must show up without a panel refresh.
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		void window.pi.gitBranches(cwd).then(
			(next) => {
				if (!cancelled) setBranches(next ? next.branches : []);
			},
			() => {
				if (!cancelled) setBranches([]);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [cwd, open]);

	// Closing forgets the list and the failure note, so reopening reads as a
	// fresh ask rather than the previous attempt's leftovers.
	const close = () => {
		setOpen(false);
		setBranches(null);
		setError(null);
	};

	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent) => {
			if (!wrapRef.current?.contains(event.target as Node)) close();
		};
		// Capture runs before the viewer's own Esc handler, so closing the
		// menu does not close the diff behind it in the same keystroke.
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				close();
			}
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey, true);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey, true);
		};
	}, [cwd, open]);

	const switchTo = async (name: string) => {
		if (name === branch) {
			close();
			return;
		}
		setBusy(true);
		setError(null);
		const result = await window.pi.gitCheckout(cwd, name);
		setBusy(false);
		if (result.ok) {
			close();
			// The worktree now belongs to the other branch; the epoch bump
			// re-lists both panels and drops the inline viewer.
			branchSwitched();
		} else {
			setError(result.error);
		}
	};

	return (
		<div className="git-branch-wrap" ref={wrapRef}>
			<button
				className={strip ? "strip-button" : "git-branch"}
				data-open={open}
				aria-haspopup="menu"
				aria-expanded={open}
				title={t("git.switchBranch") + " · " + branch}
				onClick={() => (open ? close() : setOpen(true))}
			>
				<ForkIcon size={strip ? 12 : 14} />
				<span className="git-branch-name">{branch}</span>
				<ChevronDownIcon size={11} />
			</button>
			{open ? (
				<div className="git-branch-menu" role="menu">
					{branches === null ? (
						<div className="git-branch-note">{t("git.loadingBranches")}</div>
					) : branches.length === 0 ? (
						<div className="git-branch-note">{t("git.noBranches")}</div>
					) : (
						branches.map((name) => (
							<button
								key={name}
								className="git-branch-item"
								role="menuitem"
								data-current={name === branch}
								disabled={busy}
								title={name}
								onClick={() => void switchTo(name)}
							>
								{name}
							</button>
						))
					)}
					{error ? <div className="git-branch-error">{error}</div> : null}
				</div>
			) : null}
		</div>
	);
}
