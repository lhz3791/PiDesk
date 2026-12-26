/**
 * pi's `enabledModels` patterns, resolved against the models a running agent
 * offers. pi resolves the list at process start (and on `/scoped-models` saves)
 * with minimatch globs, a `:thinkingLevel` suffix and fuzzy model references;
 * these helpers mirror the subset the desktop screen needs so its checkboxes
 * and the agent's Ctrl+P order agree on what is in scope.
 */
import { THINKING_LEVELS, type ThinkingLevel } from "../protocol/types";

const THINKING_LEVEL_SET = new Set<string>(THINKING_LEVELS);

/** The minimum a model needs for scope resolution and identity. */
export interface ScopeCandidate {
	provider: string;
	id: string;
	name?: string;
}

export interface ResolvedScopeModel<M extends ScopeCandidate> {
	model: M;
	thinkingLevel?: ThinkingLevel;
}

export interface ModelScopeResolution<M extends ScopeCandidate> {
	/** Matched models in scope order, deduplicated by provider/id. */
	models: ResolvedScopeModel<M>[];
	/** Patterns that matched nothing; pi warns about these instead of dropping them. */
	unmatched: string[];
}

/** How one model is named in the scope list. */
export function scopeModelKey(model: Pick<ScopeCandidate, "provider" | "id">): string {
	return `${model.provider}/${model.id}`;
}

function hasGlob(pattern: string): boolean {
	return /[*?[{]/.test(pattern);
}

/**
 * Splits an optional `:<thinkingLevel>` suffix. Only a known level counts, so a
 * model id containing a colon (or a trailing `foo:bar`) stays one pattern.
 */
export function splitScopePattern(pattern: string): { base: string; thinkingLevel?: ThinkingLevel } {
	const colon = pattern.lastIndexOf(":");
	if (colon > 0) {
		const suffix = pattern.slice(colon + 1);
		if (THINKING_LEVEL_SET.has(suffix)) {
			return { base: pattern.slice(0, colon), thinkingLevel: suffix as ThinkingLevel };
		}
	}
	return { base: pattern };
}

function escapeRegExp(char: string): string {
	return /[.*+?^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function globFragment(pattern: string): string {
	let source = "";
	for (let index = 0; index < pattern.length; index++) {
		const char = pattern[index]!;
		if (char === "*") {
			source += ".*";
			continue;
		}
		if (char === "?") {
			source += ".";
			continue;
		}
		if (char === "[") {
			const close = pattern.indexOf("]", index + 1);
			if (close > index + 1) {
				let body = pattern.slice(index + 1, close);
				if (body.startsWith("!") || body.startsWith("^")) body = `^${body.slice(1)}`;
				source += `[${body}]`;
				index = close;
				continue;
			}
		}
		if (char === "{") {
			let depth = 0;
			let close = -1;
			for (let at = index; at < pattern.length; at++) {
				if (pattern[at] === "{") depth++;
				else if (pattern[at] === "}") {
					depth--;
					if (depth === 0) {
						close = at;
						break;
					}
				}
			}
			if (close > index) {
				const body = pattern.slice(index + 1, close);
				const alternatives: string[] = [];
				let start = 0;
				let innerDepth = 0;
				for (let at = 0; at <= body.length; at++) {
					const part = body[at];
					if (part === "{") innerDepth++;
					else if (part === "}") innerDepth--;
					else if ((part === "," || at === body.length) && innerDepth === 0) {
						alternatives.push(body.slice(start, at));
						start = at + 1;
					}
				}
				if (alternatives.length > 1) {
					source += `(?:${alternatives.map(globFragment).join("|")})`;
					index = close;
					continue;
				}
			}
		}
		source += escapeRegExp(char);
	}
	return source;
}

function compileGlob(pattern: string): RegExp | null {
	try {
		return new RegExp(`^${globFragment(pattern)}$`, "i");
	} catch {
		// Malformed character classes (e.g. `[z-a]` or `[a-\]`) in user settings
		// must not crash scope resolution; fall back to literal matching.
		return null;
	}
}

function exactMatches<M extends ScopeCandidate>(base: string, models: readonly M[]): M[] {
	const lower = base.toLowerCase();
	const full = models.filter((model) => `${model.provider}/${model.id}`.toLowerCase() === lower);
	if (full.length) return full;
	return models.filter((model) => model.id.toLowerCase() === lower);
}

/** A fuzzy reference can resolve to a different model when pi loads the full catalog. */
export function needsScopeEntry(patterns: readonly string[] | undefined, model: ScopeCandidate): boolean {
	if (!patterns?.length) return false;
	return !patterns.some((pattern) => {
		const { base } = splitScopePattern(pattern);
		return (hasGlob(base) ? matchPattern(base, [model]) : exactMatches(base, [model])).length > 0;
	});
}

function splitProviderPrefix<M extends ScopeCandidate>(
	base: string,
	models: readonly M[],
): { provider: string; modelText: string } | undefined {
	const lower = base.toLowerCase();
	let best: { provider: string; modelText: string } | undefined;
	for (const model of models) {
		const provider = model.provider.trim().toLowerCase();
		if (!provider || (best && best.provider.length >= model.provider.length)) continue;
		if (!lower.startsWith(`${provider}/`)) continue;
		const modelText = base.slice(model.provider.length + 1).trim();
		if (modelText) best = { provider: model.provider, modelText };
	}
	return best;
}

function fuzzyMatches<M extends ScopeCandidate>(text: string, models: readonly M[]): M[] {
	const lower = text.toLowerCase();
	return models.filter(
		(model) => model.id.toLowerCase().includes(lower) || (model.name ?? "").toLowerCase().includes(lower),
	);
}

function matchPattern<M extends ScopeCandidate>(base: string, models: readonly M[]): M[] {
	const exact = exactMatches(base, models);
	if (hasGlob(base)) {
		// A literal id such as `bracketed-model[1m]` is not a glob; the exact
		// lookup above wins before falling back to minimatch semantics.
		if (exact.length) return exact;
		const regex = compileGlob(base);
		if (!regex) return [];
		return models.filter((model) => regex.test(`${model.provider}/${model.id}`) || regex.test(model.id));
	}
	if (exact.length) return exact;
	const split = splitProviderPrefix(base, models);
	if (split) {
		const pool = models.filter((model) => model.provider === split.provider);
		const inProvider = exactMatches(split.modelText, pool);
		if (inProvider.length) return inProvider;
		const fuzzy = fuzzyMatches(split.modelText, pool);
		if (fuzzy.length) return fuzzy;
	}
	return fuzzyMatches(base, models);
}

/**
 * Resolves pi's `enabledModels` patterns in order. Each model enters the scope
 * on its first match, matching pi's `resolveModelScopeFromModels` and the order
 * Ctrl+P cycles through.
 */
export function resolveModelScope<M extends ScopeCandidate>(
	patterns: readonly string[],
	models: readonly M[],
): ModelScopeResolution<M> {
	const resolved: ResolvedScopeModel<M>[] = [];
	const seen = new Set<string>();
	const unmatched: string[] = [];
	for (const raw of patterns) {
		const pattern = raw.trim();
		if (!pattern) continue;
		const { base, thinkingLevel } = splitScopePattern(pattern);
		const matches = matchPattern(base, models);
		if (!matches.length) {
			unmatched.push(raw);
			continue;
		}
		for (const model of matches) {
			const key = scopeModelKey(model);
			if (seen.has(key)) continue;
			seen.add(key);
			resolved.push({ model, ...(thinkingLevel ? { thinkingLevel } : {}) });
		}
	}
	return { models: resolved, unmatched };
}

/** What the settings screen shows: enabled models, unmatched patterns and the "all" state. */
export function resolveEnabledModels<M extends ScopeCandidate>(
	patterns: readonly string[] | undefined,
	models: readonly M[],
): ModelScopeResolution<M> & { enabledKeys: string[]; allEnabled: boolean } {
	if (!patterns || patterns.length === 0) {
		return {
			models: models.map((model) => ({ model })),
			unmatched: [],
			enabledKeys: models.map(scopeModelKey),
			allEnabled: true,
		};
	}
	const resolution = resolveModelScope(patterns, models);
	const enabledKeys = resolution.models.map(({ model }) => scopeModelKey(model));
	return {
		...resolution,
		enabledKeys,
		allEnabled: enabledKeys.length === models.length && resolution.unmatched.length === 0,
	};
}

/** Without a matching explicit scope, the picker shows all models and no stars. */
export function scopedModelKeys(
	patterns: readonly string[] | undefined,
	models: readonly ScopeCandidate[],
): string[] | null {
	if (!patterns?.length) return null;
	const keys = resolveModelScope(patterns, models).models.map(({ model }) => scopeModelKey(model));
	return keys.length ? keys : null;
}
