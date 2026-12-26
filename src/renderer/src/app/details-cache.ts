import type { HarnessId, ModelSummary, ThinkingLevel } from "@shared/protocol/types";
import type { StoreApi } from "./store-api";

export const DETAILS_CACHE_TTL_MS = 60_000;

interface CachedDetails {
	models: ModelSummary[];
	thinkingLevels: ThinkingLevel[];
	at: number;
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
	data: { models?: ModelSummary[]; thinkingLevels?: ThinkingLevel[] },
): void {
	if (!cwd || !data.models?.length) return;
	const prev = cache.get(keyOf(harness, cwd));
	cache.set(keyOf(harness, cwd), {
		models: data.models,
		thinkingLevels: data.thinkingLevels?.length ? data.thinkingLevels : (prev?.thinkingLevels ?? []),
		at: Date.now(),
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
	const { activeSessionKey: key, activeHarness: harness, cwd } = get();
	const cached = getCachedDetails(harness, cwd);
	if (cached) {
		set({
			models: cached.models,
			...(cached.thinkingLevels.length ? { thinkingLevels: cached.thinkingLevels } : {}),
		});
		const stats = await window.pi.getSessionStats(key).catch(() => undefined);
		if (get().activeSessionKey !== key) return;
		if (stats) set({ stats });
		return;
	}
	const [models, thinkingLevels, stats] = await Promise.all([
		window.pi.getAvailableModels().catch(() => undefined),
		window.pi.getAvailableThinkingLevels().catch(() => undefined),
		window.pi.getSessionStats(key).catch(() => undefined),
	]);
	if (get().activeSessionKey !== key) return;
	setCachedDetails(harness, cwd, { models, thinkingLevels });
	set({
		// A failed read keeps the previous list instead of emptying a picker.
		...(models ? { models } : {}),
		...(thinkingLevels?.length ? { thinkingLevels } : {}),
		...(stats ? { stats } : {}),
	});
}
