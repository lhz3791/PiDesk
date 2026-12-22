import { lazy, Suspense, useCallback, useRef, useState } from "react";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { ContextRing, contextTone, formatContextTokens } from "../../status";

const UsagePanel = lazy(() => import("../../usage").then((m) => ({ default: m.UsagePanel })));

/**
 * The header's context button: what the window holds and what the session cost.
 *
 * The window fill and the per-model bill are the same reading of consumption, so
 * they share one card — the fill as a meter, the bill under it, the compaction the
 * fill calls for named beside the figures. The outline of what the session
 * contains is not a consumption figure and no longer hides behind a fold here; it
 * has its own button next to this one (see `SessionHistoryControl`). The ring
 * stays the trigger's glyph because context pressure is the only figure worth a
 * glance.
 */
export function SessionInsightsControl({
	contextTokens,
	contextWindow,
	contextPercent,
	enabled,
	onCompact,
	beforeAction,
}: {
	contextTokens: number | null;
	contextWindow: number | null;
	contextPercent: number | null;
	/** The active process is ready; the gauge stays readable while it is not. */
	enabled: boolean;
	onCompact: () => void;
	/** A background pane must become the active column before its data is read. */
	beforeAction?: () => Promise<boolean>;
}) {
	const t = useT();
	const compacting = usePiStore((state) => state.session?.isCompacting ?? false);
	const canCompact = usePiStore((state) => state.activeCapabilities.compact);
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	const params =
		contextTokens === null || contextWindow === null || contextPercent === null
			? null
			: {
					used: formatContextTokens(contextTokens),
					total: formatContextTokens(contextWindow),
					percent: `${Math.round(contextPercent)}%`,
				};
	const figures = params ? t("insights.contextUsage", params) : t("insights.contextUnknown");
	// The meter clamps to a real length; an unknown fill reads as an empty track.
	const meterPercent = contextPercent === null ? 0 : Math.min(100, Math.max(0, contextPercent));

	const toggle = async () => {
		if (open) {
			close();
			return;
		}
		if (beforeAction && !(await beforeAction())) return;
		setOpen(true);
	};

	const confirm = () => {
		close();
		onCompact();
	};

	return (
		<div className="header-card-control" ref={ref}>
			<button
				className="text-button icon-toggle insights-button"
				data-tone={contextTone(contextPercent)}
				data-open={open ? "true" : "false"}
				onClick={() => void toggle()}
				aria-haspopup="dialog"
				aria-expanded={open}
				title={figures}
				aria-label={t("insights.title")}
			>
				{/* The ring shows pressure, not the numbers: the card it opens carries
				    those, so the header row keeps its glyph-only width. */}
				<ContextRing percent={contextPercent} />
			</button>
			{open ? (
				<div className="header-card" role="dialog" aria-label={t("insights.title")}>
					{/* One row for the window: its figures, the meter that draws them and the
					    compaction they call for. The bill sits below it, so no heading is needed
					    to tell the two readings apart. */}
					<div className="header-card-body">
						<div
							className="insights-context"
							data-tone={contextTone(contextPercent)}
							data-state={contextPercent === null ? "unknown" : undefined}
						>
							<span className="insights-context-usage">{figures}</span>
							{/* The same pressure the trigger's ring shows, as a length the eye can
							    judge against the whole window instead of a bare percentage. */}
							<span className="insights-meter" aria-hidden="true">
								<span className="insights-meter-fill" style={{ width: `${meterPercent}%` }} />
							</span>
							<button
								className="insights-compact"
								onClick={confirm}
								disabled={!enabled || compacting || !canCompact}
								title={t("context.compactHint")}
							>
								{compacting ? t("status.compacting") : t("context.compact")}
							</button>
						</div>
						<Suspense fallback={null}>
							<UsagePanel />
						</Suspense>
					</div>
				</div>
			) : null}
		</div>
	);
}
