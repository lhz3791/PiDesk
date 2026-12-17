/**
 * Splitting a streamed markdown message into a settled prefix and a live tail.
 *
 * While pi streams, the transcript re-renders the growing message a few times
 * per second. Parsing (and syntax-highlighting) the whole message on every tick
 * is quadratic in the message length: a long reply burned tens of milliseconds
 * per tick just to re-produce the same HTML for the paragraphs that had already
 * stopped changing. Instead, the text is cut at the latest boundary that is safe
 * to render as its own document: everything before it never changes again and
 * is memoized, and only the short tail is re-parsed per tick.
 *
 * A boundary is the position after a blank line that lies outside every fenced
 * code block, where the next non-blank line neither starts an indented
 * construct nor a list item. Splitting between list items would render them as
 * separate lists, and splitting inside a code fence would break the block in
 * two; both are held in the tail until they are complete. Anything that still
 * slips through is transient — the settled message is rendered from the full
 * text once `message_end` replaces the stream.
 */

/** A list item in any of markdown's marker styles. */
const LIST_MARKER = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

interface ConfirmedBoundary {
	/** Boundary offset in the text (end of the settled segment). */
	cut: number;
	/** Start offset of the line that confirmed `cut` (safe incremental resume point). */
	confirmLineStart: number;
	/** Whether the confirming line already ended with `\n` and is therefore immutable under append. */
	complete: boolean;
}

/** Walks the lines from `startIndex`, reporting every confirmed boundary to `emit`. */
function scanBoundaries(text: string, startIndex: number, emit: (boundary: ConfirmedBoundary) => void): void {
	// Index after a blank-line run, held until the next line decides whether the
	// construct that follows continues across it.
	let pending: number | null = null;
	let inFence = false;
	let fence = "";
	for (let index = startIndex; index < text.length;) {
		const lineEnd = text.indexOf("\n", index);
		const stop = lineEnd === -1 ? text.length : lineEnd;
		const line = text.slice(index, stop);
		const trimmed = line.trim();
		if (inFence) {
			// A closing fence is the marker repeated, nothing else on the line.
			if (trimmed.startsWith(fence) && /^[`~]+$/.test(trimmed)) inFence = false;
		} else if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
			// A fence starts a fresh block, so a blank line before it settles.
			if (pending !== null) {
				emit({ cut: pending, confirmLineStart: index, complete: lineEnd !== -1 });
				pending = null;
			}
			fence = trimmed.slice(0, 3);
			inFence = true;
		} else if (trimmed === "") {
			pending ??= stop + 1;
		} else {
			const continues = /^\s{4,}|^\t/.test(line) || LIST_MARKER.test(line);
			if (pending !== null) {
				if (!continues) {
					emit({ cut: pending, confirmLineStart: index, complete: lineEnd !== -1 });
				}
				pending = null;
			}
		}
		index = stop + 1;
	}
}

export interface StreamedSegments {
	/** Settled slices of the message, oldest first. */
	parts: string[];
	/** The still-growing end of the message. */
	tail: string;
}

interface SegmentCache {
	/** Prefix length up to which `lockedParts` and `resumeAt` are immutable under append. */
	text: string;
	/** Settled parts whose confirming line already ended with `\n`. */
	lockedParts: string[];
	/** End offset of the last locked part. */
	lockedEnd: number;
	/** Start offset of the confirming line for the last locked part (`0` when none). */
	resumeAt: number;
	/** Last returned result for exact-hit deduplication. */
	result: StreamedSegments;
}

// Single-entry incremental cache: during streaming, each tick passes `prev + delta`,
// so resuming from the last newline-terminated confirming line keeps scanning O(N)
// instead of O(N²) over the full message.
let lastScan: SegmentCache | null = null;

/**
 * Cuts a streamed message into settled segments and a live tail, splitting at
 * every confirmed boundary.
 *
 * The result is a pure function of the text: reusing the locked prefix on append
 * produces bit-for-bit identical segments while keeping each tick linear in the
 * live tail rather than the whole message.
 */
export function splitStreamedSegments(text: string): StreamedSegments {
	if (lastScan && text === lastScan.text) return lastScan.result;

	let parts: string[];
	let previous: number;
	let startIndex: number;
	if (lastScan && lastScan.lockedEnd > 0 && text.startsWith(lastScan.text)) {
		parts = lastScan.lockedParts.slice();
		previous = lastScan.lockedEnd;
		startIndex = lastScan.resumeAt;
	} else {
		parts = [];
		previous = 0;
		startIndex = 0;
	}

	let lockedCount = parts.length;
	let lockedEnd = previous;
	let resumeAt = startIndex;

	scanBoundaries(text, startIndex, ({ cut, confirmLineStart, complete }) => {
		parts.push(text.slice(previous, cut));
		previous = cut;
		if (complete) {
			lockedCount = parts.length;
			lockedEnd = cut;
			resumeAt = confirmLineStart;
		}
	});

	const result: StreamedSegments = { parts, tail: text.slice(previous) };
	lastScan = {
		text,
		lockedParts: lockedCount === parts.length ? parts : parts.slice(0, lockedCount),
		lockedEnd,
		resumeAt,
		result,
	};
	return result;
}
