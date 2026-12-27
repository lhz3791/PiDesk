/**
 * Per-model usage accounting.
 *
 * A session that switches models, or routes through one, cannot say where its
 * cost came from when only pi's session total is shown. The entries behind that
 * total name their model, so this is the grouping the usage card draws — and
 * it is pure, so it is asserted here rather than through a rendered card.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { UsageModelDetail } from "../src/renderer/src/features/usage/components/UsageModelDetail";
import { UsageReport } from "../src/renderer/src/features/usage/components/UsageReport";
import {
	costShares,
	promptCacheShare,
	sessionUsageByModel,
	sessionUsageWithStats,
	tokenShares,
	TOOLS_USAGE_KEY,
	UNATTRIBUTED_USAGE_KEY,
} from "../src/shared/domain/usage";
import {
	formatCost,
	formatShare,
	formatTokenCount,
	usageRowLabel,
} from "../src/renderer/src/features/usage/lib/format";

interface UsageParts {
	costInput?: number;
	costOutput?: number;
	costCacheRead?: number;
	costCacheWrite?: number;
	reasoning?: number;
	cacheWrite1h?: number;
}

function usage(input: number, output: number, cost: number, cacheRead = 0, cacheWrite = 0, parts: UsageParts = {}) {
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		...(parts.reasoning !== undefined ? { reasoning: parts.reasoning } : {}),
		...(parts.cacheWrite1h !== undefined ? { cacheWrite1h: parts.cacheWrite1h } : {}),
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: {
			input: parts.costInput ?? 0,
			output: parts.costOutput ?? 0,
			cacheRead: parts.costCacheRead ?? 0,
			cacheWrite: parts.costCacheWrite ?? 0,
			total: cost,
		},
	};
}

function assistant(provider: string, model: string, value: ReturnType<typeof usage>, responseModel?: string) {
	return {
		type: "message",
		id: `${provider}-${model}`,
		message: {
			role: "assistant",
			provider,
			model,
			...(responseModel ? { responseModel } : {}),
			usage: value,
			content: [],
		},
	};
}

describe("usage by model", () => {
	it("bills each reply to the model that answered it", () => {
		const { rows, totals } = sessionUsageByModel([
			assistant("anthropic", "claude-sonnet-4-5", usage(1000, 200, 0.05)),
			assistant("openai", "gpt-5", usage(500, 100, 0.02)),
			assistant("anthropic", "claude-sonnet-4-5", usage(2000, 400, 0.1)),
		]);

		// Largest cost first, so the model that dominates the bill leads the dialog.
		expect(rows.map((row) => row.key)).toEqual(["anthropic/claude-sonnet-4-5", "openai/gpt-5"]);
		expect(rows[0]).toMatchObject({ input: 3000, output: 600, tokens: 3600, messages: 2 });
		expect(rows[1]).toMatchObject({ tokens: 600, messages: 1 });
		expect(totals).toMatchObject({ tokens: 4200, cost: 0.17, messages: 3 });
	});

	it("attributes a routed reply to the concrete model the provider picked", () => {
		// `openrouter/auto` resolves to a real model in `responseModel`; billing the
		// row to the router name would hide which model was actually used.
		const { rows } = sessionUsageByModel([assistant("openrouter", "auto", usage(100, 10, 0.01), "qwen/qwen3-coder")]);
		expect(rows[0]).toMatchObject({ key: "openrouter/qwen/qwen3-coder", model: "qwen/qwen3-coder" });
	});

	it("groups summaries and tool-reported usage apart from the models", () => {
		// Compaction and branch summaries are billed to the session like any reply,
		// but they belong to no answer; leaving them out would make the rows
		// disagree with the session total.
		const { rows, totals } = sessionUsageByModel([
			assistant("anthropic", "claude", usage(100, 10, 0.01)),
			{ type: "compaction", id: "c1", usage: usage(5000, 500, 0.03) },
			{ type: "message", id: "t1", message: { role: "toolResult", usage: usage(0, 0, 0.002) } },
			{
				type: "usage",
				id: "u1",
				kind: "cache_warm",
				provider: "anthropic",
				model: "claude",
				usage: usage(0, 0, 0.004),
			},
		]);

		const tools = rows.find((row) => row.key === TOOLS_USAGE_KEY);
		expect(tools).toMatchObject({ tokens: 5500, cost: 0.032 });
		// A separate `usage` entry names its own model, so it stays a model row.
		expect(rows.find((row) => row.key === "anthropic/claude")).toMatchObject({ cost: 0.014 });
		// Two rows: the grouped summaries and the model the cache warming was billed to.
		expect(rows).toHaveLength(2);
		expect(totals.tokens).toBe(5610);
	});

	it("keeps a reply that named no model instead of dropping its cost", () => {
		const { rows } = sessionUsageByModel([
			{ type: "message", id: "old", message: { role: "assistant", usage: usage(10, 5, 0.001) } },
		]);
		expect(rows.map((row) => row.key)).toEqual([UNATTRIBUTED_USAGE_KEY]);
	});

	it("shows nothing for entries without a billed token or a price", () => {
		// A local model bills nothing, and a fresh session has only user messages:
		// neither should list a 0 row in the dialog.
		expect(sessionUsageByModel([{ type: "message", id: "u", message: { role: "user", content: "hi" } }])).toEqual({
			rows: [],
			totals: {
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
			},
		});
		expect(sessionUsageByModel([assistant("ollama", "llama", usage(0, 0, 0))]).rows).toEqual([]);
	});

	it("ignores malformed entries instead of failing the whole read", () => {
		// Session files are parsed from JSONL: a truncated line, a null, or a usage
		// object with missing fields must not throw in the middle of a total.
		const { rows, totals } = sessionUsageByModel([
			null,
			"nonsense",
			{},
			{ type: "usage", id: "u", usage: { input: "lots" } },
			assistant("anthropic", "claude", usage(100, 10, 0.01)),
		]);
		expect(rows).toHaveLength(1);
		expect(totals).toMatchObject({ tokens: 110, cost: 0.01 });
	});

	it("counts cache reads and writes in the token total without double counting", () => {
		const { rows } = sessionUsageByModel([assistant("anthropic", "claude", usage(10, 5, 0.1, 900, 85))]);
		expect(rows[0]).toMatchObject({ cacheRead: 900, cacheWrite: 85, tokens: 1000 });
	});

	it("shares each model's tokens and cost of the session", () => {
		const { rows } = sessionUsageByModel([
			assistant("anthropic", "claude", usage(1000, 200, 0.05)),
			assistant("openai", "gpt-5", usage(500, 100, 0.02)),
			assistant("anthropic", "claude", usage(2000, 400, 0.1)),
		]);
		// 3.6k of 4.2k tokens and 15 of 17 cents: the row order and the shares
		// answer the same question, so they must agree.
		expect(rows[0]!.tokens).toBe(3600);
		expect(rows[0]!.cost).toBeCloseTo(0.15);
		expect(rows[0]!.tokenShare).toBeCloseTo(3600 / 4200);
		expect(rows[0]!.costShare).toBeCloseTo(0.15 / 0.17);
		expect(rows[1]!.tokenShare).toBeCloseTo(600 / 4200);
		expect(rows[1]!.costShare).toBeCloseTo(0.02 / 0.17);
	});

	it("splits the token total into the four billed kinds", () => {
		// Shares are taken over the four kinds, so the bar fills the whole width:
		// 100 fresh prompt tokens, 850 cache reads and 50 output tokens make 1000.
		const { totals } = sessionUsageByModel([assistant("anthropic", "claude", usage(100, 50, 0.1, 850, 0))]);
		const shares = tokenShares(totals);
		expect(shares.map((slice) => slice.key)).toEqual(["input", "output", "cacheRead"]);
		expect(shares.map((slice) => slice.amount)).toEqual([100, 50, 850]);
		expect(shares[0]!.share).toBeCloseTo(0.1);
		expect(shares[2]!.share).toBeCloseTo(0.85);
	});

	it("attributes the bill to the kind that caused it", () => {
		// The provider's own cost split, not the catalog ratio: output prices differ
		// per model, so only the reported parts can say what the money bought.
		const usageSplit = usage(100, 50, 0.3, 850, 0, { costInput: 0.05, costOutput: 0.2, costCacheRead: 0.05 });
		const { totals } = sessionUsageByModel([assistant("anthropic", "claude", usageSplit)]);
		expect(totals).toMatchObject({ costInput: 0.05, costOutput: 0.2, costCacheRead: 0.05, costCacheWrite: 0 });
		const shares = costShares(totals);
		expect(shares.map((slice) => slice.key)).toEqual(["input", "output", "cacheRead"]);
		expect(shares[1]!.share).toBeCloseTo(0.2 / 0.3);
	});

	it("leaves the cost mix empty when the provider only reports a total", () => {
		// A provider-reported total has no per-kind parts to draw: the dialog shows
		// the amount and says so rather than inventing proportions.
		const { totals } = sessionUsageByModel([assistant("openrouter", "auto", usage(100, 10, 0.02))]);
		expect(totals.cost).toBeCloseTo(0.02);
		expect(costShares(totals)).toEqual([]);
	});

	it("keeps reasoning inside the output instead of billing it twice", () => {
		// `reasoning` is a subset of `output` (per pi-ai), so it explains where the
		// output went but never adds a token to the session total.
		const { totals, rows } = sessionUsageByModel([
			assistant("anthropic", "claude", usage(10, 100, 0.02, 0, 0, { reasoning: 40 })),
		]);
		expect(totals).toMatchObject({ output: 100, reasoning: 40, tokens: 110 });
		expect(tokenShares(totals).find((slice) => slice.key === "output")?.amount).toBe(100);
		expect(rows[0]).toMatchObject({ output: 100, reasoning: 40, tokens: 110 });
	});

	it("keeps the 1h cache-write split inside the cache-write total", () => {
		const { totals } = sessionUsageByModel([
			assistant("anthropic", "claude", usage(0, 0, 0.01, 0, 85, { cacheWrite1h: 40 })),
		]);
		expect(totals).toMatchObject({ cacheWrite: 85, cacheWrite1h: 40, tokens: 85 });
	});

	it("reports a cache hit only when the provider served one", () => {
		// A provider without prompt caching bills every token as fresh input; a 0%
		// hit rate would read as a fault instead of as "this model has no cache".
		expect(promptCacheShare({ input: 100, cacheRead: 850, cacheWrite: 50 })).toBeCloseTo(0.85);
		expect(promptCacheShare({ input: 100, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
		expect(promptCacheShare({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
	});
});

describe("usage formatting", () => {
	it("rounds token counts to the order of magnitude a reader compares", () => {
		expect(formatTokenCount(820)).toBe("820");
		expect(formatTokenCount(12_400)).toBe("12.4k");
		expect(formatTokenCount(128_000)).toBe("128k");
		expect(formatTokenCount(1_062_000)).toBe("1.06M");
		expect(formatTokenCount(Number.NaN)).toBe("0");
		expect(formatTokenCount(-5)).toBe("0");
	});

	it("keeps a fraction of a cent readable instead of printing $0.00", () => {
		expect(formatCost(0.0042)).toBe("$0.0042");
		expect(formatCost(0.1234)).toBe("$0.123");
		expect(formatCost(1.234)).toBe("$1.23");
		expect(formatCost(12)).toBe("$12.00");
		expect(formatCost(0)).toBe("$0");
		expect(formatCost(Number.NaN)).toBe("$0");
	});

	it("keeps a tenth of a percent below ten and rounds above it", () => {
		// A model that used 0.04% of the session must not display as 0%, and the
		// extra digit above ten percent is noise in a four-bucket comparison.
		expect(formatShare(0.85)).toBe("85%");
		expect(formatShare(0.1234)).toBe("12%");
		expect(formatShare(0.012)).toBe("1.2%");
		expect(formatShare(0.0004)).toBe("<0.1%");
		expect(formatShare(0)).toBe("0%");
		expect(formatShare(undefined)).toBe("0%");
	});

	it("lists a row by its model name and falls back to the bucket key", () => {
		expect(usageRowLabel({ provider: "anthropic", model: "claude", key: "anthropic/claude" })).toBe("claude");
		expect(usageRowLabel({ provider: "anthropic", key: "anthropic/" })).toBe("anthropic");
		expect(usageRowLabel({ key: "Tools" })).toBe("Tools");
	});
});

describe("usage report markup", () => {
	// The card itself needs the desktop bridge; the report takes the loaded
	// buckets, so it can be rendered here. Labels are left to the i18n tests: the
	// server snapshot of the settings store is the store's initial state, so a
	// locale set in this file would not reach the component anyway.
	const single = sessionUsageByModel([
		assistant(
			"anthropic",
			"claude",
			usage(100, 50, 0.3, 850, 0, { costInput: 0.05, costOutput: 0.2, costCacheRead: 0.05 }),
		),
	]);
	const multi = sessionUsageByModel([
		assistant(
			"anthropic",
			"claude",
			usage(1000, 200, 0.15, 850, 0, { costInput: 0.05, costOutput: 0.1, costCacheRead: 0.005 }),
		),
		assistant("openai", "gpt-5", usage(500, 100, 0.02)),
	]);

	it("aligns session totals below the breakdown, with exact counts and cache math on hover", () => {
		const report = sessionUsageByModel([
			assistant(
				"test",
				"example",
				usage(12400, 3200, 0.117, 86000, 1600, {
					costInput: 0.0372,
					costOutput: 0.048,
					costCacheRead: 0.0258,
					costCacheWrite: 0.006,
				}),
			),
		]);
		const html = renderToStaticMarkup(createElement(UsageReport, { usage: report }));
		expect(html).toContain("usage-headline");
		expect(html.match(/usage-kind-grid/g)).toHaveLength(1);
		expect(html.match(/\$0\.117/g)).toHaveLength(1);
		expect(html).toMatch(/usage-kind-name.*usage-total-rule.*title="103,200 Tokens">103,200<.*\$0\.117.*usage-cache/s);
		expect(html).toContain("86,000 ÷ 100,000");
		expect(html).toContain("<strong>86.0%</strong>");
		expect(html.replace(/<[^>]*>/g, "")).not.toMatch(/86,000|100,000|每条回复|per reply/);
	});

	it("keeps the cache rate without a reasoning caption in the overview and model detail", () => {
		const report = sessionUsageByModel([assistant("test", "model", usage(0, 653, 0, 1000, 0, { reasoning: 503 }))]);
		const overview = renderToStaticMarkup(createElement(UsageReport, { usage: report }));
		const detail = renderToStaticMarkup(createElement(UsageModelDetail, { row: report.rows[0]! }));
		expect(overview).not.toContain("usage-meta");
		expect(overview).toContain(">1,653<");
		for (const html of [overview, detail]) {
			expect(html).toContain("<strong>100.0%</strong>");
			expect(html.replace(/<[^>]*>/g, "")).not.toMatch(/503|77%|推理|reasoning/i);
		}
	});

	it("keeps totals without itemized pricing or cached tokens", () => {
		const report = sessionUsageByModel([assistant("test", "model", usage(800, 200, 0.25))]);
		const html = renderToStaticMarkup(createElement(UsageReport, { usage: report }));
		expect(html).toMatch(/usage-total-rule.*1,000.*\$0\.250/s);
		expect(html).toContain(">—<");
		expect(html).not.toContain("usage-cache");
	});

	it("keeps a reported token total even without a breakdown or a price", () => {
		const report = sessionUsageByModel([{ type: "usage", model: "example", usage: { totalTokens: 103200 } }]);
		const html = renderToStaticMarkup(createElement(UsageReport, { usage: report }));
		expect(html).toContain('data-cost="false"');
		expect(html).toContain(">103,200<");
		expect(html).not.toMatch(/usage-cache|usage-bar|\$/);
	});

	it("omits unreported prices from the model list too", () => {
		const report = sessionUsageByModel([
			assistant("a", "first", usage(800, 200, 0)),
			assistant("b", "second", usage(20, 50, 0)),
		]);
		const html = renderToStaticMarkup(createElement(UsageReport, { usage: report }));
		expect(html).toContain('class="usage-list" data-cost="false"');
		expect(html).not.toMatch(/usage-cost|\$/);
	});

	it("shows a single model's mix once, under its name and without a table", () => {
		const html = renderToStaticMarkup(createElement(UsageReport, { usage: single }));

		expect(html).toContain("usage-single");
		expect(html).toContain("claude");
		expect(html).not.toContain("usage-list");
		// Each billed kind is one line carrying both its tokens and its cost; the
		// empty cache-write bucket must not add a zero row.
		expect(html.match(/usage-kind-name/g)).toHaveLength(3);
		expect(html).toContain("850");
		expect(html).toContain("$0.200");
		// 850 of 1000 tokens came back from the cache.
		expect(html).toContain("85%");
	});

	it("lists the models of a switched session and expands one into its own split", () => {
		const html = renderToStaticMarkup(createElement(UsageReport, { usage: multi }));

		expect(html).toContain("usage-list");
		expect(html).not.toContain("usage-single");
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain("gpt-5");
		// The overview has one total row, shared by all models.
		expect(html).toContain("usage-share");
		expect(html.match(/usage-total-rule/g)).toHaveLength(1);

		const detail = renderToStaticMarkup(createElement(UsageModelDetail, { row: multi.rows[0]! }));
		expect(detail).toContain("usage-kind-grid");
		expect(detail).not.toMatch(/usage-total-rule|每条回复|per reply/);
		expect(detail).toContain("usage-cache");
		expect(detail).toContain("850");
		expect(detail).toContain("$0.050");
	});
});

it("uses the whole-session snapshot until per-model data catches up without adding it twice", () => {
	const partial = sessionUsageByModel([assistant("a", "m", usage(100, 20, 0.1))]);
	const stats = { tokens: { input: 200, output: 40, cacheRead: 100, cacheWrite: 10, total: 350 }, cost: 0.5 };
	const aggregate = sessionUsageWithStats(partial, stats);
	expect(aggregate).toMatchObject({ rows: [], totals: { tokens: 350, cacheRead: 100, cacheWrite: 10, cost: 0.5 } });
	expect(sessionUsageWithStats(null, stats)).toEqual(aggregate);
	const full = sessionUsageByModel([assistant("a", "m", usage(200, 40, 0.5, 100, 10))]);
	expect(sessionUsageWithStats(full, stats)).toBe(full);
	expect(sessionUsageWithStats(full, null)).toBe(full);
});
