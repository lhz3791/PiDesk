import { collapsePreview, type SessionTreeRow } from "@shared/domain/session-tree";

import type { TranscriptItem } from "../../chat";

type TargetRow = Pick<SessionTreeRow, "kind" | "preview" | "timestamp" | "messageTimestamp">;

function closestMatch(candidates: readonly TranscriptItem[], time: number): string | undefined {
	let best: { id: string; distance: number } | undefined;
	for (const item of candidates) {
		const distance = Number.isNaN(time) || !item.timestamp ? 0 : Math.abs(item.timestamp - time);
		if (!best || distance < best.distance) best = { id: item.id, distance };
	}
	return best?.id;
}

/**
 * Disk reads carry the original entry id. Live RPC messages only have the
 * creation time, which can precede the history entry by an entire model turn.
 * Keep the preview fallback for optimistic prompts and older pi sessions.
 */
export function transcriptTargetsForRows(
	items: readonly TranscriptItem[],
	rows: readonly (TargetRow & { id: string })[],
): Map<string, string> {
	const saved = new Map<string, string>();
	const timed = new Map<string, string | null>();
	const previews = new Map<string, TranscriptItem[]>();
	for (const item of items) {
		if (item.entryId) {
			saved.set(item.entryId, item.id);
			continue;
		}
		if (item.kind !== "user" && item.kind !== "assistant" && item.kind !== "custom") continue;
		if (item.timestamp) {
			const key = item.kind + item.timestamp;
			// Two messages in one millisecond need their text to disambiguate.
			timed.set(key, timed.has(key) ? null : item.id);
		}
		const preview = collapsePreview(item.text?.trim() || item.errorMessage || "");
		if (!preview) continue;
		const key = item.kind + preview;
		const bucket = previews.get(key);
		if (bucket) bucket.push(item);
		else previews.set(key, [item]);
	}

	const found = new Map<string, string>();
	for (const row of rows) {
		const exact = saved.get(row.id) ?? (row.messageTimestamp && timed.get(row.kind + row.messageTimestamp));
		if (exact) {
			found.set(row.id, exact);
			continue;
		}
		if (!row.preview) continue;
		const candidates = previews.get(row.kind + row.preview);
		if (!candidates) continue;
		// A repeated prompt in the live tail cannot stand in for an older,
		// compacted copy that has its own timestamp.
		const compatible = row.messageTimestamp
			? candidates.filter((item) => !item.timestamp || item.streaming || item.timestamp === row.messageTimestamp)
			: candidates;
		const target = closestMatch(compatible, row.messageTimestamp ?? Date.parse(row.timestamp ?? ""));
		if (target) found.set(row.id, target);
	}
	return found;
}

export function transcriptTargetForRow(
	items: readonly TranscriptItem[],
	row: TargetRow & { id?: string },
): string | undefined {
	if (row.id) {
		const exact = items.find((item) => item.entryId === row.id);
		if (exact) return exact.id;
	}
	const id = row.id ?? "";
	return transcriptTargetsForRows(items, [{ ...row, id }]).get(id);
}
