/**
 * Searching the transcript.
 *
 * A match is a case-insensitive substring of what an item can be read as: its
 * message text, its thinking, or a tool call's arguments and output. Matches
 * are counted per item — that is the unit the transcript can scroll to and
 * flash — and the total drives the find bar's counter.
 */
import type { TranscriptItem } from "./transcript";

/** One item that matched, with how many times it matched. */
export interface TranscriptSearchMatch {
	itemId: string;
	count: number;
}

export interface TranscriptSearch {
	/** Items that matched, in transcript order. */
	items: TranscriptSearchMatch[];
	/** Occurrences across all matched items; the find bar's counter. */
	total: number;
}

function countOccurrences(haystack: string, needle: string): number {
	if (!needle) return 0;
	let count = 0;
	let index = haystack.indexOf(needle);
	while (index >= 0) {
		count += 1;
		index = haystack.indexOf(needle, index + needle.length);
	}
	return count;
}

/** The item's readable strings, without joining them into one big allocation. */
function fieldsOf(item: TranscriptItem): string[] {
	const fields: string[] = [];
	if (item.text) fields.push(item.text);
	if (item.thinking) fields.push(item.thinking);
	if (item.tool) {
		fields.push(item.tool.output);
		// Arguments too: a search for a file name should find the `read` or
		// `grep` call that named it, not only its (often truncated) output.
		try {
			fields.push(JSON.stringify(item.tool.args));
		} catch {
			// A circular args object cannot be stringified; searching the rest.
		}
	}
	return fields;
}

/** Case-insensitive search over the transcript; an empty query matches nothing. */
export function searchTranscript(items: readonly TranscriptItem[], query: string): TranscriptSearch {
	const needle = query.trim().toLowerCase();
	if (!needle) return { items: [], total: 0 };
	const matches: TranscriptSearchMatch[] = [];
	let total = 0;
	for (const item of items) {
		let count = 0;
		for (const field of fieldsOf(item)) {
			count += countOccurrences(field.toLowerCase(), needle);
		}
		if (count > 0) {
			matches.push({ itemId: item.id, count });
			total += count;
		}
	}
	return { items: matches, total };
}

/**
 * Where one occurrence lives: its item and its index inside that item.
 *
 * The find bar navigates occurrences but can only scroll to items, so it maps
 * the global number back onto the item plus which occurrence within it is the
 * current one — that is what the DOM highlight marks as the active match.
 */
export interface TranscriptMatchPosition {
	itemId: string;
	localIndex: number;
}

/** Maps one global occurrence index onto the item holding it.
 *
 * Matches are numbered across the whole transcript, so the find bar maps one
 * occurrence index (0-based) back to the item it should scroll to. `undefined`
 * when the index is past the end, which a shrinking result set can produce.
 */
export function matchAt(search: TranscriptSearch, occurrence: number): TranscriptMatchPosition | undefined {
	let seen = 0;
	for (const match of search.items) {
		if (occurrence < seen + match.count) return { itemId: match.itemId, localIndex: occurrence - seen };
		seen += match.count;
	}
	return undefined;
}
