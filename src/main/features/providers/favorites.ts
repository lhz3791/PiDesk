import { serializeAgentSettings } from "@shared/domain/agent-settings";
import { resolveModelScope, scopedModelKeys, scopeModelKey, type ScopeCandidate } from "@shared/domain/model-scope";
import type { DefaultModel } from "@shared/protocol/types";

import { localProviderFiles, readSettings } from "./files";

type FavoriteEdit = DefaultModel & { enabled: boolean };

function removeFavorite(patterns: string[], models: ScopeCandidate[], key: string): string[] {
	return patterns.flatMap((pattern) => {
		const matches = resolveModelScope([pattern], models).models;
		if (!matches.some(({ model }) => scopeModelKey(model) === key)) return [pattern];
		// Pi has no per-model exclusion in a wildcard. Expand only a pattern
		// covering this model, preserving the other matches and their effort.
		return matches.flatMap(({ model, thinkingLevel }) => {
			const other = scopeModelKey(model);
			return other === key ? [] : [thinkingLevel ? `${other}:${thinkingLevel}` : other];
		});
	});
}

/** The native host supplies the live Pi catalog. Re-read settings inside the write lock. */
export async function piModelFavorites(models: ScopeCandidate[], edit?: FavoriteEdit): Promise<string[]> {
	const files = localProviderFiles();
	const settings = await readSettings(files);
	const patterns: unknown = settings.raw.enabledModels === undefined ? [] : settings.raw.enabledModels;
	if (!Array.isArray(patterns) || !patterns.every((pattern) => typeof pattern === "string")) {
		throw new Error("Invalid enabledModels in Pi settings");
	}
	const keys = scopedModelKeys(patterns, models) ?? [];
	if (!edit) return keys;
	if (!models.some(({ provider, id }) => edit.provider === provider && edit.id === id)) {
		throw new Error("Model is unavailable");
	}
	const key = scopeModelKey(edit);
	if (keys.includes(key) === edit.enabled) return keys;
	const next = edit.enabled ? [...patterns, key] : removeFavorite(patterns, models, key);
	const result = scopedModelKeys(next, models) ?? [];
	if (result.includes(key) !== edit.enabled) throw new Error("Ambiguous Pi model pattern");
	await files.writeSettings(serializeAgentSettings({ ...settings.raw, enabledModels: next }));
	return result;
}
