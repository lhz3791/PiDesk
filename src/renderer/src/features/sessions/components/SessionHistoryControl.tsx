import { lazy, Suspense, useCallback, useRef, useState } from "react";

import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { HistoryIcon } from "../../../shared/ui";

const HistoryPanel = lazy(() => import("../../history").then((m) => ({ default: m.HistoryPanel })));

/**
 * The header's history button, sitting beside the context gauge.
 *
 * The outline used to be a folded section of the session card, where it shared a
 * card sized for a meter and cost a second click to reach, for a reading that is
 * not about consumption at all. It keeps that card's shape, position and
 * dismissal but owns its button; the panel reads the tree when the card mounts,
 * so the read is paid per open instead of on every transcript frame.
 */
export function SessionHistoryControl({
	beforeAction,
	disabled,
}: {
	disabled?: boolean;
	/** A background pane must become the active column before its tree is read. */
	beforeAction?: () => Promise<boolean>;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	const toggle = async () => {
		if (open) {
			close();
			return;
		}
		if (beforeAction && !(await beforeAction())) return;
		setOpen(true);
	};

	return (
		<div className="header-card-control" ref={ref}>
			<button
				disabled={disabled}
				className="text-button icon-toggle"
				data-open={open ? "true" : "false"}
				onClick={() => void toggle()}
				aria-haspopup="dialog"
				aria-expanded={open}
				title={t("insights.history")}
				aria-label={t("insights.history")}
			>
				<HistoryIcon />
			</button>
			{open ? (
				<div className="header-card" role="dialog" aria-label={t("history.title")}>
					<div className="header-card-body">
						<Suspense fallback={null}>
							<HistoryPanel onClose={close} />
						</Suspense>
					</div>
				</div>
			) : null}
		</div>
	);
}
