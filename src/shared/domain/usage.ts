/**
 * Model usage accounting for one session, by model.
 *
 * Both the open session (pi's `get_entries`) and a stored file (the JSONL reader)
 * hand over entries of the same shape, so the grouping lives here once and stays
 * pure. The buckets mirror what pi's own `/session` command prints: an assistant
 * message is billed to the model that answered it (`responseModel` when a router
 * picked a concrete one), a tool result or a compaction summary to `Tools`, and a
 * `usage` entry to the model its entry names.
 *
 * The totals keep the split pi bills by — fresh input, output, cache read, cache
 * write, and the cost each of those contributed — because one token total cannot
 * say whether a session was cheap (cache reads) or expensive (output).
 */
import type { SessionStats, UsageInfo } from "../protocol/types";

/** Where usage without a model attribution is grouped. */
export const TOOLS_USAGE_KEY = "Tools";
/** Where a reply that named neither provider nor model is grouped. */
export const UNATTRIBUTED_USAGE_KEY = "Unattributed";

/** The four billed token kinds, in the order the dialog lists them. */
export const USAGE_KINDS = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export interface UsageTotals {
	/** Fresh prompt tokens, billed at the input rate. */
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** Subset of `cacheWrite` written with 1h retention; only Anthropic reports it. */
	cacheWrite1h: number;
	/** Reasoning tokens the provider reported; a subset of `output`, never added to it. */
	reasoning: number;
	tokens: number;
	cost: number;
	/** What each token kind contributed to `cost`, when the provider reports the split. */
	costInput: number;
	costOutput: number;
	costCacheRead: number;
	costCacheWrite: number;
	/** Assistant messages billed to this model. */
	messages: number;
}

export interface ModelUsage extends UsageTotals {
	/** `provider/model`, or `Tools` for summaries and tool-reported usage. */
	key: string;
	provider?: string;
	model?: string;
	/** Share of the session's billed tokens, 0–1. */
	tokenShare: number;
	/** Share of the session's billed cost, 0–1. */
	costShare: number;
}

export interface SessionUsage {
	rows: ModelUsage[];
	totals: UsageTotals;
}

/** One kind's amount and its share of the whole it belongs to, 0–1. */
export interface UsageShare {
	key: UsageKind;
	amount: number;
	share: number;
}

interface UsageEntry {
	type?: unknown;
	message?: unknown;
	usage?: unknown;
	provider?: unknown;
	model?: unknown;
}

function emptyTotals(): UsageTotals {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cacheWrite1h: 0,
		reasoning: 0,
		tokens: 0,
		cost: 0,
		costInput: 0,
		costOutput: 0,
		costCacheRead: 0,
		costCacheWrite: 0,
		messages: 0,
	};
}

function addUsage(totals: UsageTotals, usage: unknown): void {
	if (!usage || typeof usage !== "object") return;
	const value = usage as Partial<UsageInfo> & { totalTokens?: unknown };
	const number = (input: unknown) => (typeof input === "number" && Number.isFinite(input) && input > 0 ? input : 0);
	const money = (amount: unknown) => (typeof amount === "number" && Number.isFinite(amount) && amount > 0 ? amount : 0);
	const input = number(value.input);
	const output = number(value.output);
	const cacheRead = number(value.cacheRead);
	const cacheWrite = number(value.cacheWrite);
	const cost = value.cost && typeof value.cost === "object" ? value.cost : undefined;

	totals.input += input;
	totals.output += output;
	totals.cacheRead += cacheRead;
	totals.cacheWrite += cacheWrite;
	totals.cacheWrite1h += number(value.cacheWrite1h);
	totals.reasoning += number(value.reasoning);
	totals.tokens += number(value.totalTokens) || input + output + cacheRead + cacheWrite;
	totals.cost += money(cost?.total);
	totals.costInput += money(cost?.input);
	totals.costOutput += money(cost?.output);
	totals.costCacheRead += money(cost?.cacheRead);
	totals.costCacheWrite += money(cost?.cacheWrite);
}

/**
 * One bucket key plus the model behind it, or `undefined` when the entry carries
 * no usage at all.
 *
 * A message without `provider`/`model` (a tool result, a compaction summary) is
 * grouped as `Tools` rather than dropped: those generations are billed to the
 * session exactly like an assistant message, and leaving them out would make the
 * rows disagree with the session total.
 */
function bucketOf(
	entry: UsageEntry,
): { key: string; provider?: string; model?: string; assistant: boolean } | undefined {
	if (entry.type === "message" && entry.message && typeof entry.message === "object") {
		const message = entry.message as { role?: unknown; usage?: unknown } & Record<string, unknown>;
		if (!message.usage) return undefined;
		if (message.role === "assistant") {
			const provider = typeof message.provider === "string" ? message.provider : "";
			const model = typeof message.responseModel === "string" ? message.responseModel : String(message.model ?? "");
			// An entry written before pi recorded attribution still has cost, so it is
			// kept under its own row instead of being dropped from the breakdown.
			if (!provider && !model) return { key: UNATTRIBUTED_USAGE_KEY, assistant: true };
			return { key: `${provider}/${model}`, provider, model, assistant: true };
		}
		if (message.role === "toolResult") return { key: TOOLS_USAGE_KEY, assistant: false };
		return undefined;
	}
	if (entry.type === "usage" && entry.usage) {
		const provider = typeof entry.provider === "string" ? entry.provider : "";
		const model = typeof entry.model === "string" ? entry.model : "";
		return { key: `${provider}/${model}`, provider, model, assistant: false };
	}
	if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
		return { key: TOOLS_USAGE_KEY, assistant: false };
	}
	return undefined;
}

/**
 * Groups a session's entries into per-model totals, largest cost first.
 *
 * A row with no billed token and no cost is dropped: providers that price nothing
 * (a local model, a subscription) would otherwise list every model as a 0 row.
 * Each surviving row also carries its share of the session, so the dialog can
 * rank models without a second pass over the entries.
 */
export function sessionUsageByModel(entries: readonly unknown[]): SessionUsage {
	const buckets = new Map<string, ModelUsage>();
	const totals = emptyTotals();
	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as UsageEntry;
		const bucket = bucketOf(entry);
		if (!bucket) continue;
		const usage = entry.type === "message" ? (entry.message as { usage?: unknown }).usage : entry.usage;

		let row = buckets.get(bucket.key);
		if (!row) {
			row = {
				key: bucket.key,
				...(bucket.provider !== undefined ? { provider: bucket.provider } : {}),
				...(bucket.model !== undefined ? { model: bucket.model } : {}),
				tokenShare: 0,
				costShare: 0,
				...emptyTotals(),
			};
			buckets.set(bucket.key, row);
		}
		addUsage(totals, usage);
		addUsage(row, usage);
		if (bucket.assistant) {
			row.messages += 1;
			totals.messages += 1;
		}
	}

	const rows = [...buckets.values()]
		.filter((row) => row.tokens > 0 || row.cost > 0)
		.map((row) => ({
			...row,
			tokenShare: totals.tokens > 0 ? row.tokens / totals.tokens : 0,
			costShare: totals.cost > 0 ? row.cost / totals.cost : 0,
		}))
		.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
	return { rows, totals };
}

/** A live thread snapshot can be ahead of saved entries, or the only
 * accounting available on replay. Never add the two sources together. */
export function sessionUsageWithStats(
	entries: SessionUsage | null,
	stats: Pick<SessionStats, "tokens" | "cost"> | null,
): SessionUsage | null {
	if (!stats?.tokens || !(stats.tokens.total > (entries?.totals.tokens ?? 0))) return entries;
	const { input, output, cacheRead, cacheWrite, total } = stats.tokens;
	return {
		rows: [],
		totals: { ...emptyTotals(), input, output, cacheRead, cacheWrite, tokens: total, cost: stats.cost },
	};
}

function slicesOf(amounts: ReadonlyArray<readonly [UsageKind, number]>): UsageShare[] {
	const total = amounts.reduce((sum, [, amount]) => sum + amount, 0);
	if (!(total > 0)) return [];
	return amounts
		.filter(([, amount]) => amount > 0)
		.map(([key, amount]) => ({
			key,
			amount,
			// Providers have shipped splits where the parts double-count; clamping keeps a
			// bar from overflowing its track.
			share: Math.max(0, Math.min(1, amount / total)),
		}));
}

/**
 * The token mix of a total, in kind order, zero kinds removed.
 *
 * Shares are computed over the four kinds rather than `totals.tokens`: that total
 * is what the provider reported, while this bar answers which parts made it up.
 */
export function tokenShares(totals: UsageTotals): UsageShare[] {
	return slicesOf([
		["input", totals.input],
		["output", totals.output],
		["cacheRead", totals.cacheRead],
		["cacheWrite", totals.cacheWrite],
	]);
}

/**
 * What each token kind was billed for, so the cost bar answers "was the money in
 * output or in re-reading the prompt?".
 *
 * A provider that reports only a total leaves this empty; the dialog then shows
 * the amount without a split instead of inventing proportions.
 */
export function costShares(totals: UsageTotals): UsageShare[] {
	return slicesOf([
		["input", totals.costInput],
		["output", totals.costOutput],
		["cacheRead", totals.costCacheRead],
		["cacheWrite", totals.costCacheWrite],
	]);
}

/** Billed prompt tokens: fresh input, cache reads and cache writes. */
export function promptTokens(totals: Pick<UsageTotals, "input" | "cacheRead" | "cacheWrite">): number {
	return totals.input + totals.cacheRead + totals.cacheWrite;
}

/**
 * Share of the prompt served from cache, 0–1, or `undefined` when no cache read
 * was billed.
 *
 * The denominator is every prompt token billed, which is the split pi's own
 * `/session` prints: counting only fresh input would report 100% for a turn that
 * cached its whole prompt and paid for the write.
 */
export function promptCacheShare(totals: Pick<UsageTotals, "input" | "cacheRead" | "cacheWrite">): number | undefined {
	const prompt = promptTokens(totals);
	if (!(prompt > 0) || !(totals.cacheRead > 0)) return undefined;
	// Providers have shipped splits where the parts double-count; a share above the
	// whole is clamped rather than printed as 120%.
	return Math.min(1, totals.cacheRead / prompt);
}

/**
 * Share of the output the provider reported as reasoning, 0–1, or `undefined`
 * when it reported none.
 *
 * Reasoning is already inside `output`, so this is a split of the output bill, not
 * another quantity to add to it.
 */
export function reasoningShare(totals: Pick<UsageTotals, "output" | "reasoning">): number | undefined {
	if (!(totals.output > 0) || !(totals.reasoning > 0)) return undefined;
	return Math.min(1, totals.reasoning / totals.output);
}
