import { scopeModelKey } from "@shared/domain/model-scope";
import type { HarnessId, ModelSummary, ThinkingLevel } from "@shared/protocol/types";
import type { StoreApi } from "./store-api";

export const DETAILS_CACHE_TTL_MS = 60_000;

interface CachedDetails {
	models: ModelSummary[];
	thinkingLevels?: ThinkingLevel[];
	levelModel?: string;
	at: number;
}

// The model catalog belongs to the workspace, but Pi reports levels for the active model.
function levelModel(harness: HarnessId, model?: ModelSummary): string | undefined {
	return harness === "pi" && model ? scopeModelKey(model) : undefined;
}

const cache = new Map<string, CachedDetails>();

function keyOf(harness: HarnessId, cwd: string): string {
	return `${harness}::${cwd}`;
}

export function getCachedDetails(harness: HarnessId, cwd: string): CachedDetails | undefined {
	if (!cwd) return undefined;
	const entry = cache.get(keyOf(harness, cwd));
	if (!entry) return undefined;
	if (Date.now() - entry.at > DETAILS_CACHE_TTL_MS) {
		cache.delete(keyOf(harness, cwd));
		return undefined;
	}
	return entry;
}

export function setCachedDetails(
	harness: HarnessId,
	cwd: string,
	data: { model?: ModelSummary; models?: ModelSummary[]; thinkingLevels?: ThinkingLevel[] },
): void {
	if (!cwd) return;
	const prev = getCachedDetails(harness, cwd);
	const models = data.models ?? prev?.models;
	if (!models?.length) return;
	const model = levelModel(harness, data.model);
	cache.set(keyOf(harness, cwd), {
		models,
		levelModel: model,
		thinkingLevels: data.thinkingLevels ?? (prev?.levelModel === model ? prev?.thinkingLevels : undefined),
		at: data.models || !prev ? Date.now() : prev.at,
	});
}

export function invalidateDetailsCache(harness?: HarnessId, cwd?: string): void {
	if (!harness && !cwd) {
		cache.clear();
		return;
	}
	if (harness && cwd) {
		cache.delete(keyOf(harness, cwd));
		return;
	}
	for (const key of cache.keys()) {
		if (harness && key.startsWith(`${harness}::`)) cache.delete(key);
		else if (cwd && key.endsWith(`::${cwd}`)) cache.delete(key);
	}
}

export function clearDetailsCache(): void {
	cache.clear();
}

export async function refreshSessionDetails({ get, set }: StoreApi): Promise<void> {
	// A switch replaces the whole view, so an answer that describes the previous
	// session must not put its models or statistics on the new one.
	const { activeSessionKey: key, activeHarness: harness, cwd, session } = get();
	const model = levelModel(harness, session?.model);
	const cached = getCachedDetails(harness, cwd);
	const stats = get().refreshStats();
	if (cached?.thinkingLevels && cached.levelModel === model) {
		set({ models: cached.models, thinkingLevels: cached.thinkingLevels });
		return stats;
	}
	if (harness === "pi") set({ thinkingLevels: [] });
	const [models, thinkingLevels] = await Promise.all([
		cached ? undefined : window.pi.getAvailableModels().catch(() => undefined),
		window.pi.getAvailableThinkingLevels().catch(() => undefined),
		stats,
	]);
	if (get().activeSessionKey !== key || levelModel(harness, get().session?.model) !== model) return;
	setCachedDetails(harness, cwd, { model: session?.model, models, thinkingLevels });
	set({
		models: models ?? cached?.models ?? get().models,
		...(thinkingLevels ? { thinkingLevels } : {}),
	});
}
