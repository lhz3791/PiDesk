import { Fragment } from "react";

import { costShares, tokenShares, USAGE_KINDS, type UsageShare, type UsageTotals } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { formatCost, formatShare, formatTokenCount } from "../lib/format";
import { USAGE_KIND_LABELS } from "../lib/labels";

/** Model expansions already have a header and totals on their parent row. */
export function UsageKindTable({ totals, overview = false }: { totals: UsageTotals; overview?: boolean }) {
	const t = useT();
	const tokens = tokenShares(totals);
	const costs = costShares(totals);
	const tokenMap = new Map(tokens.map((slice) => [slice.key, slice]));
	const costMap = new Map(costs.map((slice) => [slice.key, slice]));
	const kinds = USAGE_KINDS.filter((kind) => tokenMap.has(kind) || costMap.has(kind));
	// A provider can supply a single total without a per-kind breakdown.
	const hasCost = costs.length > 0 || (overview && totals.cost > 0);
	if (!overview && kinds.length === 0) return null;

	return (
		<div className="usage-kinds">
			{overview && tokens.length > 0 ? <UsageBar slices={tokens} formatAmount={formatTokenCount} /> : null}
			<div className="usage-kind-grid" data-cost={hasCost ? "true" : "false"}>
				{overview ? (
					<>
						<span className="usage-kind-head" />
						<span className="usage-kind-head">{t("usage.tokens")}</span>
						{hasCost ? <span className="usage-kind-head">{t("usage.cost")}</span> : null}
					</>
				) : null}
				{kinds.map((kind) => (
					<Fragment key={kind}>
						<span className="usage-kind-name">
							<span className="usage-swatch" data-kind={kind} />
							<span className="usage-kind-label">{t(USAGE_KIND_LABELS[kind])}</span>
						</span>
						<AmountCell slice={tokenMap.get(kind)} format={formatTokenCount} />
						{hasCost ? <AmountCell slice={costMap.get(kind)} format={formatCost} /> : null}
					</Fragment>
				))}
				{overview ? (
					<>
						<span className="usage-total-rule" aria-hidden="true" />
						<span className="usage-total">{t("usage.total")}</span>
						<span
							className="usage-total usage-kind-amount"
							title={t("usage.exactTokens", { count: totals.tokens.toLocaleString("en-US") })}
						>
							{totals.tokens.toLocaleString("en-US")}
						</span>
						{hasCost ? (
							<span className="usage-total usage-kind-amount" title={t("usage.hint")}>
								{formatCost(totals.cost)}
							</span>
						) : null}
					</>
				) : null}
			</div>
		</div>
	);
}

/** The mix as one stacked bar: parts of a single total sit end to end. */
function UsageBar({ slices, formatAmount }: { slices: UsageShare[]; formatAmount: (amount: number) => string }) {
	return (
		<div className="usage-bar" aria-hidden="true">
			{slices.map((slice) => (
				<span
					key={slice.key}
					data-kind={slice.key}
					style={{ flexGrow: slice.share }}
					title={`${formatAmount(slice.amount)} · ${formatShare(slice.share)}`}
				/>
			))}
		</div>
	);
}

/** One cell: the amount, then its share in the muted trailing span. */
function AmountCell({ slice, format }: { slice: UsageShare | undefined; format: (amount: number) => string }) {
	if (!slice) return <span className="usage-kind-amount">—</span>;
	return (
		<span className="usage-kind-amount">
			{format(slice.amount)}
			<span className="usage-share">{formatShare(slice.share)}</span>
		</span>
	);
}
