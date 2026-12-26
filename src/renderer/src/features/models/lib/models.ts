import { scopeModelKey } from "@shared/domain/model-scope";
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
