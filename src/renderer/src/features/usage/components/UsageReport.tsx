import { useState, type ReactNode } from "react";

import { TOOLS_USAGE_KEY, type SessionUsage } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { ChevronRightIcon } from "../../../shared/ui";
import { formatCost, formatShare, formatTokenCount, usageRowLabel } from "../lib/format";
import { UsageKindTable } from "./UsageKindTable";
import { UsageMeta } from "./UsageMeta";
import { UsageModelDetail } from "./UsageModelDetail";

/** Only sessions with multiple billing buckets need the expandable breakdown. */
export function UsageReport({ usage, rate }: { usage: SessionUsage; rate?: ReactNode }) {
	const t = useT();
	const [openKey, setOpenKey] = useState<string | null>(null);
	const { rows, totals } = usage;
	const single = rows.length === 1 ? rows[0] : undefined;

	return (
		<div className="usage-content">
			<div className="usage-headline">
				{single ? (
					<span className="usage-single" title={single.key}>
						{single.key === TOOLS_USAGE_KEY ? t("usage.tools") : usageRowLabel(single)}
					</span>
				) : (
					<span className="usage-title">{t(rows.length ? "usage.title" : "usage.sessionTotals")}</span>
				)}
				{rate}
				{rows.length ? (
					<span className="usage-headline-meta">{t("usage.replies", { count: totals.messages })}</span>
				) : null}
			</div>
			<UsageKindTable totals={totals} overview />
			<UsageMeta totals={totals} />
			{rows.length > 1 ? (
				<div className="usage-list" data-cost={totals.cost > 0 ? "true" : "false"}>
					<div className="usage-row" data-head="true">
						<span className="usage-model">{t("usage.colModel")}</span>
						<span className="usage-tokens">{t("usage.tokens")}</span>
						{totals.cost > 0 ? <span className="usage-cost">{t("usage.cost")}</span> : null}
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
									<span
										className="usage-tokens"
										title={t("usage.exactTokens", { count: row.tokens.toLocaleString("en-US") })}
									>
										{formatTokenCount(row.tokens)}
										{totals.tokens > 0 ? <span className="usage-share">{formatShare(row.tokenShare)}</span> : null}
									</span>
									{totals.cost > 0 ? (
										<span className="usage-cost">
											{row.cost > 0 ? formatCost(row.cost) : "—"}
											{row.cost > 0 ? <span className="usage-share">{formatShare(row.costShare)}</span> : null}
										</span>
									) : null}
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
