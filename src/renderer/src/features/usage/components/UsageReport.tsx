import { useState } from "react";

import { TOOLS_USAGE_KEY, type SessionUsage } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { ChevronRightIcon } from "../../../shared/ui";
import { formatCost, formatShare, formatTokenCount, usageRowLabel } from "../lib/format";
import { UsageKindTable } from "./UsageKindTable";
import { UsageMeta } from "./UsageMeta";
import { UsageModelDetail } from "./UsageModelDetail";

/**
 * The loaded usage report, deduplicated around one rule: every figure is
 * printed once. The headline carries the session's cost, tokens and replies —
 * the old section totals, the summary line and the table's total row were the
 * same three numbers twice over.
 *
 * A session billed to a single model is that model: its mix is shown once under
 * its name, with no table whose one row would repeat the overview and expand
 * into it again. Only a session that switched models grows the list, and a row
 * there expands into that model's own split.
 */
export function UsageReport({ usage }: { usage: SessionUsage }) {
	const t = useT();
	const [openKey, setOpenKey] = useState<string | null>(null);
	const { rows, totals } = usage;
	const single = rows.length === 1 ? rows[0] : undefined;
	const subject = single ?? totals;

	return (
		<div className="usage-content">
			<div className="usage-headline">
				{/* The pricing note rides on the cost itself, so the card closes on the
				    outline's instruction rather than a second explanatory paragraph. A
				    single model's name sits on the same line as the cost it explains. */}
				<span className="usage-headline-cost" title={t("usage.hint")}>
					{formatCost(totals.cost)}
				</span>
				{single ? (
					<span className="usage-single" title={single.key}>
						{single.key === TOOLS_USAGE_KEY ? t("usage.tools") : usageRowLabel(single)}
					</span>
				) : null}
				<span className="usage-headline-meta">
					{t("usage.headline", { tokens: formatTokenCount(totals.tokens), messages: totals.messages })}
				</span>
			</div>
			<UsageKindTable totals={subject} bars />
			<UsageMeta totals={subject} />
			{rows.length > 1 ? (
				<div className="usage-list">
					<div className="usage-row" data-head="true">
						<span className="usage-model">{t("usage.colModel")}</span>
						<span className="usage-tokens">{t("usage.tokens")}</span>
						<span className="usage-cost">{t("usage.cost")}</span>
					</div>
					{rows.map((row) => {
						const open = openKey === row.key;
						const tools = row.key === TOOLS_USAGE_KEY;
						return (
							<div className="usage-model-block" key={row.key}>
								<button
									type="button"
									className="usage-row"
									data-tools={tools ? "true" : undefined}
									aria-expanded={open}
									onClick={() => setOpenKey(open ? null : row.key)}
									title={tools ? t("usage.tools") : row.key}
								>
									<span className="usage-model">
										<ChevronRightIcon size={10} />
										<span className="usage-model-name">{tools ? t("usage.tools") : usageRowLabel(row)}</span>
									</span>
									<span className="usage-tokens">
										{formatTokenCount(row.tokens)}
										{totals.tokens > 0 ? <span className="usage-share">{formatShare(row.tokenShare)}</span> : null}
									</span>
									<span className="usage-cost">
										{formatCost(row.cost)}
										{totals.cost > 0 ? <span className="usage-share">{formatShare(row.costShare)}</span> : null}
									</span>
								</button>
								{open ? <UsageModelDetail row={row} /> : null}
							</div>
						);
					})}
				</div>
			) : null}
		</div>
	);
}
