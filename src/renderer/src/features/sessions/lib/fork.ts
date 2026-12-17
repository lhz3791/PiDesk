/**
 * Matching a transcript row to pi's fork points.
 *
 * `get_messages` does not carry entry ids, so a row is matched to its fork point
 * by text. The list is in conversation order, so the last exact match is the row
 * on screen when the same prompt was sent twice — unless the caller knows which
 * of those duplicates it means, which is what `fromEnd` is for.
 */
import type { ForkMessage } from "@shared/protocol/types";

/**
 * Fork point carrying exactly this text, or `undefined` when none does.
 *
 * `fromEnd` counts backwards from the newest prompt (0 is the last time the text
 * was sent). Counting from the end rather than the start is what keeps the answer
 * stable while the conversation grows: the newest prompt is the one the user just
 * sent, so its number is 0 when the reply is streaming and still 0 afterwards,
 * while a count from the start shifts whenever an older prompt appears.
 */
export function matchForkEntry(points: ForkMessage[], text: string, fromEnd?: number): string | undefined {
	const matches = points.filter((point) => point.text === text);
	if (matches.length === 0) return undefined;
	if (fromEnd === undefined) return matches[matches.length - 1]?.entryId;
	// Clamp instead of returning nothing: an out-of-range count comes from a
	// transcript that dropped part of the branch (a compaction), and the closest
	// real prompt is a better answer than a dead button.
	const index = Math.min(Math.max(fromEnd, 0), matches.length - 1);
	return matches[matches.length - 1 - index]?.entryId;
}
