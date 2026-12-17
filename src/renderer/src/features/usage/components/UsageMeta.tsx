import { costShares, promptCacheShare, reasoningShare, type UsageTotals } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { formatCost, formatShare, formatTokenCount } from "../lib/format";

/**
 * The figures a kind table cannot carry: cache hit rate, reasoning inside the
 * output, 1h cache writes and the per-reply price.
 *
 * The session overview and a model's expansion use the same line for their own
 * totals; the derived prompt sum the old report printed is gone, because the
 * kind rows above already add up to it.
 */
export function UsageMeta({ totals, replies = false }: { totals: UsageTotals; replies?: boolean }) {
	const t = useT();
	const cache = promptCacheShare(totals);
	const reasoning = reasoningShare(totals);
	const noSplit = totals.cost > 0 && costShares(totals).length === 0;
	const items: string[] = [];
	if (replies && totals.messages > 0) items.push(t("usage.replies", { count: totals.messages }));
	if (cache !== undefined) items.push(t("usage.cacheHitDetail", { share: formatShare(cache) }));
	if (totals.messages > 0 && totals.cost > 0) {
		items.push(t("usage.costPerReply", { cost: formatCost(totals.cost / totals.messages) }));
	}
	if (reasoning !== undefined) {
		items.push(
			t("usage.reasoningDetail", { tokens: formatTokenCount(totals.reasoning), share: formatShare(reasoning) }),
		);
	}
	if (totals.cacheWrite1h > 0)
		items.push(t("usage.cacheWrite1hDetail", { tokens: formatTokenCount(totals.cacheWrite1h) }));
	if (noSplit) items.push(t("usage.noCostSplit"));
	if (items.length === 0) return null;

	return (
		<div className="usage-meta">
			{items.map((item) => (
				<span key={item}>{item}</span>
			))}
		</div>
	);
}
