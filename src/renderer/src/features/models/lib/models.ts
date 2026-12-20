import { resolveEnabledModels, scopeModelKey } from "@shared/domain/model-scope";
import type { DefaultModel, ModelSummary } from "@shared/protocol/types";

export type ModelTab = "scoped" | "all";

/** Open on the current model's list, even after switching to a model outside the scope. */
export function initialModelTab(keys: readonly string[] | null, current?: DefaultModel): ModelTab {
	return keys && (!current || keys.includes(scopeModelKey(current))) ? "scoped" : "all";
}

/**
 * Groups models by provider for the open dropdown.
 *
 * The composer drops the provider from the closed control because it repeats on
 * every entry; grouping is what keeps multiple providers distinguishable once
 * the list is open. Order follows first appearance so the current provider's
 * models stay near the top.
 */
export function groupModelsByProvider(models: ModelSummary[]): Array<[string, ModelSummary[]]> {
	const groups = new Map<string, ModelSummary[]>();
	for (const model of models) {
		const existing = groups.get(model.provider);
		if (existing) existing.push(model);
		else groups.set(model.provider, [model]);
	}
	return [...groups.entries()];
}

/**
 * The id shown beside a picker row's name, or null when it would only repeat
 * the name. Providers often derive the display name from the id (GLM-5.3-Flash
 * / glm-5.3-flash), so printing both said one name twice; case and space-vs-
 * dash spelling are the same word, not information. An id that really differs
 * (DeepSeek V4.1 Flash / deepseek-v4.1-flash-1017) still earns its slot — it is
 * what `set_model` and the config files answer to.
 */
export function modelDetail(model: ModelSummary): string | null {
	const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "-");
	return squash(model.name || model.id) === squash(model.id) ? null : model.id;
}

/**
 * The models inside pi's `enabledModels` scope, or null when no scope applies.
 * Used by the status-bar picker: like pi's own model selector, the picker opens
 * on this scoped set when one is configured and offers the full list behind a
 * scope switch.
 */
export function scopedModelKeys(patterns: readonly string[] | undefined, models: ModelSummary[]): string[] | null {
	if (!patterns?.length) return null;
	const resolved = resolveEnabledModels(patterns, models);
	// A scope with no matching model is ignored by pi, so the picker must fall
	// back to every model instead of showing an empty scoped list.
	return resolved.models.length ? resolved.enabledKeys : null;
}

/** The rows the picker lists: the scoped models in scope order, or all when unscoped. */
export function modelsForScope(
	models: ModelSummary[],
	scopedKeys: readonly string[] | null,
	tab: ModelTab = "scoped",
): ModelSummary[] {
	if (!scopedKeys || tab === "all") return models;
	const byKey = new Map(models.map((model) => [scopeModelKey(model), model]));
	const scoped: ModelSummary[] = [];
	for (const key of scopedKeys) {
		const model = byKey.get(key);
		if (model) scoped.push(model);
	}
	return scoped;
}
