import { Fragment } from "react";

import { costShares, tokenShares, USAGE_KINDS, type UsageShare, type UsageTotals } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { formatCost, formatShare, formatTokenCount } from "../lib/format";
import { USAGE_KIND_LABELS } from "../lib/labels";

/**
 * One billed whole as a kind table: each kind's tokens and cost on the same
 * line, with the token mix bar above it when it is the report's headline mix.
 * The bar needs no caption of its own: the headline already says "tokens", and
 * the column heads, when there are two columns to tell apart, name the rest.
 * The cost distribution is read from the cost column's shares, so a second bar
 * over the same four kinds would only repeat it.
 *
 * A model's expansion sits under the list whose head already names the columns,
 * so it drops the head row rather than naming them a second time.
 */
export function UsageKindTable({ totals, bars = false }: { totals: UsageTotals; bars?: boolean }) {
	const t = useT();
	const tokens = tokenShares(totals);
	const costs = costShares(totals);
	const tokenMap = new Map(tokens.map((slice) => [slice.key, slice]));
	const costMap = new Map(costs.map((slice) => [slice.key, slice]));
	const kinds = USAGE_KINDS.filter((kind) => tokenMap.has(kind) || costMap.has(kind));
	// A provider that reports only a total has no per-kind cost to fill a column
	// with; the headline still carries the amount and the meta line says why.
	const hasCost = costs.length > 0;
	if (kinds.length === 0) return null;
	const showHead = bars && hasCost;

	return (
		<div className="usage-kinds">
			{bars ? <UsageBar slices={tokens} formatAmount={formatTokenCount} /> : null}
			<div className="usage-kind-grid" data-cost={hasCost ? "true" : "false"}>
				{showHead ? (
					<>
						<span className="usage-kind-head" />
						<span className="usage-kind-head">{t("usage.tokens")}</span>
						<span className="usage-kind-head">{t("usage.cost")}</span>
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
