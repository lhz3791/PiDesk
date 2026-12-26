/**
 * Formatting for the usage tab of the session card.
 *
 * The numbers are reference figures, so they are rounded to the order of
 * magnitude a reader compares (`12.4k`), and a cost below one cent keeps its
 * precision instead of collapsing to `$0.00`, which reads as free.
 */

/**
 * Token count for the card: `820`, `12.4k`, `128k`, `1.06M`.
 *
 * Deliberately finer than the compact button's `formatContextTokens`, which
 * rounds to the order of magnitude that only has to convey pressure. Here two
 * models are compared against each other, so `12.4k` against `11.8k` carries a
 * difference that `12k` against `12k` would hide.
 */
export function formatTokenCount(tokens: number): string {
	if (!Number.isFinite(tokens) || tokens <= 0) return "0";
	if (tokens < 1000) return String(Math.round(tokens));
	if (tokens < 1_000_000) {
		const thousands = tokens / 1000;
		return `${thousands < 100 ? thousands.toFixed(1) : Math.round(thousands)}k`;
	}
	return `${(tokens / 1_000_000).toFixed(2)}M`;
}

/**
 * A billed amount: `$0.0042`, `$0.123`, `$12.30`.
 *
 * Most single turns land below a cent, where two decimals would print a real
 * charge as `$0.00`; above a dollar the extra digits are noise.
 */
export function formatCost(cost: number): string {
	if (!Number.isFinite(cost) || cost <= 0) return "$0";
	if (cost >= 1) return `$${cost.toFixed(2)}`;
	if (cost >= 0.01) return `$${cost.toFixed(3)}`;
	return `$${cost.toFixed(4)}`;
}

/**
 * A share of a whole as a percentage: `84.7%`, `12%`, `<0.1%`.
 *
 * The dialog compares a handful of buckets, so one decimal is kept below ten
 * percent; a real but tiny share stays visible instead of collapsing to `0%`,
 * which would read as "nothing was billed to this kind".
 */
export function formatShare(share: number | undefined): string {
	if (share === undefined || !Number.isFinite(share) || share <= 0) return "0%";
	const percent = Math.min(1, share) * 100;
	if (percent < 0.1) return "<0.1%";
	if (percent < 10) return `${percent.toFixed(1)}%`;
	return `${Math.round(percent)}%`;
}

/** A positive hit rate must never round down to a displayed zero. */
export function formatCacheRate(share: number | undefined): string | undefined {
	if (share === undefined || !Number.isFinite(share) || share <= 0) return undefined;
	return share < 0.001 ? "<0.1%" : `${(share * 100).toFixed(1)}%`;
}

/** The name a usage row is listed under: the model id, or its provider when unnamed. */
export function usageRowLabel(row: { provider?: string; model?: string; key: string }): string {
	return row.model || row.provider || row.key;
}
