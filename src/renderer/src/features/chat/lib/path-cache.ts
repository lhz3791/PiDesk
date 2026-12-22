import { snapshotCost } from "./snapshot-cost";
import type { ToolRun, TranscriptItem } from "./transcript";

/**
 * Path-indexed LRU cache of rendered transcripts.
 *
 * Unlike `sessionSnapshots` (which lives only while a process keeps its
 * ephemeral `sessionKey`), entries here survive key rotation (`try_reuse_idle`)
 * and idle reaping so switching back to a recent session paints instantly.
 */
export interface CachedTranscript {
	path: string;
	items: TranscriptItem[];
	tools: Record<string, ToolRun>;
	transcriptOffset: number;
	transcriptTotal: number;
}

const MAX_PATH_SNAPSHOTS = 16;
const PATH_CACHE_BUDGET = 8 * 1024 * 1024;
const pathCache = new Map<string, CachedTranscript>();

export function savePathSnapshot(entry: CachedTranscript): void {
	if (!entry.path || entry.items.length === 0) return;
	pathCache.delete(entry.path);
	pathCache.set(entry.path, entry);
	let bytes = 0;
	for (const view of pathCache.values()) bytes += snapshotCost(view);
	for (const [oldest, view] of pathCache) {
		if (pathCache.size <= MAX_PATH_SNAPSHOTS && bytes <= PATH_CACHE_BUDGET) break;
		if (oldest === entry.path) continue;
		bytes -= snapshotCost(view);
		pathCache.delete(oldest);
	}
}

export function getPathSnapshot(path: string | undefined): CachedTranscript | undefined {
	if (!path) return undefined;
	const entry = pathCache.get(path);
	if (!entry) return undefined;
	// Refresh LRU recency.
	pathCache.delete(path);
	pathCache.set(path, entry);
	return entry;
}

export function deletePathSnapshot(path: string | undefined): void {
	if (path) pathCache.delete(path);
}

export function clearPathSnapshots(): void {
	pathCache.clear();
}
