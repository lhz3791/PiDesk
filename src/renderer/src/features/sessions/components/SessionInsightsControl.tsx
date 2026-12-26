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
	compacting,
	onCompact,
	beforeAction,
	disabled,
}: {
	disabled?: boolean;
	contextTokens: number | null;
	contextWindow: number | null;
	contextPercent: number | null;
	/** The active process is ready; the gauge stays readable while it is not. */
	enabled: boolean;
	compacting: boolean;
	onCompact: () => void;
	/** A background pane must become the active column before its data is read. */
	beforeAction?: () => Promise<boolean>;
}) {
	const t = useT();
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
	const figures = params
		? t("insights.contextUsage", params)
		: contextTokens !== null
			? t("insights.contextCount", { used: contextTokens.toLocaleString("en-US") })
			: t("insights.contextUnknown");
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
				disabled={disabled}
				className="text-button icon-toggle insights-button"
				data-tone={contextTone(contextPercent)}
				data-open={open ? "true" : "false"}
				onClick={() => void toggle()}
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-busy={compacting}
				title={compacting ? t("status.compacting") : figures}
				aria-label={t("insights.title")}
			>
				<ContextRing percent={contextPercent} compacting={compacting} />
			</button>
			{open ? (
				<div className="header-card" role="dialog" aria-label={t("insights.title")}>
					<div className="header-card-body">
						<div
							className="insights-context"
							data-tone={contextTone(contextPercent)}
							data-state={contextPercent === null ? "unknown" : undefined}
						>
							<div className="insights-context-usage">
								{params ? (
									<div className="insights-context-figures">
										<span>
											{t("insights.contextLabel")} <strong>{params.percent}</strong>
										</span>
										<span className="insights-context-counts">
											<span>{t("insights.contextUsed", params)}</span>
											<span>{t("insights.contextLimit", params)}</span>
										</span>
									</div>
								) : (
									<span>{figures}</span>
								)}
								<span className="insights-meter" aria-hidden="true">
									<span className="insights-meter-fill" style={{ width: `${meterPercent}%` }} />
								</span>
							</div>
							<button
								type="button"
								className="insights-compact"
								onClick={confirm}
								disabled={!enabled || compacting || !canCompact}
								aria-label={compacting ? t("status.compacting") : t("context.compactLabel")}
								aria-busy={compacting}
								title={t("context.compactHint")}
							>
								{compacting ? t("context.compacting") : t("context.compact")}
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
