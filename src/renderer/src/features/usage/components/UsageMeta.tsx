import { costShares, promptCacheShare, promptTokens, type UsageTotals } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { formatCacheRate, formatTokenCount } from "../lib/format";

/** Session or model cache hits use billed prompt tokens only. */
export function UsageMeta({ totals, replies = false }: { totals: UsageTotals; replies?: boolean }) {
	const t = useT();
	const cache = formatCacheRate(promptCacheShare(totals));
	const noSplit = totals.cost > 0 && costShares(totals).length === 0;
	const items: string[] = [];
	if (replies && totals.messages > 0) items.push(t("usage.replies", { count: totals.messages }));
	if (totals.cacheWrite1h > 0)
		items.push(t("usage.cacheWrite1hDetail", { tokens: formatTokenCount(totals.cacheWrite1h) }));
	if (noSplit) items.push(t("usage.noCostSplit"));
	return (
		<>
			{cache ? (
				<div
					className="usage-cache"
					title={t("usage.cacheHint", {
						read: totals.cacheRead.toLocaleString("en-US"),
						input: promptTokens(totals).toLocaleString("en-US"),
					})}
				>
					<span>{t("usage.cacheHit")}</span>
					<strong>{cache}</strong>
				</div>
			) : null}
			{items.length > 0 ? (
				<div className="usage-meta">
					{items.map((item) => (
						<span key={item}>{item}</span>
					))}
				</div>
			) : null}
		</>
	);
}
