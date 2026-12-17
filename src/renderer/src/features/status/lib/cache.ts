/**
 * Prompt-cache reporting for the status bar.
 *
 * A hit rate only exists once a provider actually served tokens from its cache.
 * Models without prompt caching bill every token as fresh input, and a session's
 * first turn writes the cache without reading it, so both would show a permanent
 * `0%` for something that is not a fault. The metric stays hidden until
 * `cacheRead` is non-zero instead.
 *
 * The denominator is every prompt token that was billed — fresh input, cache reads
 * and cache writes — which is the split pi's own `/cost` uses
 * (`input + cacheRead + cacheWrite`). Counting only fresh input would report 100%
 * for a turn that cached its whole prompt and paid for the write, so the number
 * here matches what the CLI prints for the same session.
 */
interface PromptTokens {
	input: number;
	cacheRead: number;
	cacheWrite: number;
}

/**
 * Share of the prompt that came back from the cache, 0–1, or `undefined` when
 * there is nothing to report: no tokens billed yet, or no cache reads at all.
 */
export function cacheHitRate(tokens: PromptTokens | undefined): number | undefined {
	if (!tokens) return undefined;
	const promptTokens = tokens.input + tokens.cacheRead + tokens.cacheWrite;
	if (!Number.isFinite(promptTokens) || promptTokens <= 0) return undefined;
	if (!Number.isFinite(tokens.cacheRead) || tokens.cacheRead <= 0) return undefined;
	// Providers have shipped splits where the parts double-count; a share above the
	// whole is clamped rather than printed as 120%.
	return Math.min(1, tokens.cacheRead / promptTokens);
}

/**
 * Formats a hit rate for the status bar. Below ten percent a decimal keeps two
 * nearly identical sessions apart; above that the fraction of a percent is noise.
 */
export function formatCacheRate(rate: number | undefined): string | undefined {
	if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return undefined;
	const percent = Math.min(1, rate) * 100;
	// A share that rounds to 0% reads as "no caching" while the provider did serve
	// some, so it is dropped rather than printed as a bare zero.
	if (percent < 0.05) return undefined;
	return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
}
