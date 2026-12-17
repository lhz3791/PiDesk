/**
 * Painting search matches onto the mounted transcript.
 *
 * The model search (lib/search.ts) counts matches across the whole transcript,
 * including items the list keeps off-DOM, so the paint works only on what is
 * mounted and never drives rendering. The CSS Custom Highlight API fits that:
 * ranges over the rendered text nodes are styled by `::highlight()` rules in
 * styles.css, without touching how any transcript component renders.
 */
import { useEffect, useRef, type RefObject } from "react";

import type { TranscriptMatchPosition } from "./search";

const MATCH_HIGHLIGHT = "transcript-search-match";
const ACTIVE_HIGHLIGHT = "transcript-search-active";

function highlightSupported(): boolean {
	return typeof Highlight !== "undefined" && Boolean(CSS.highlights);
}

/** Ranges for every occurrence of the query inside the container's text nodes. */
function collectMatches(root: Element, query: string): Range[] {
	const ranges: Range[] = [];
	const needle = query.trim().toLowerCase();
	if (!needle) return ranges;
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	let node = walker.nextNode();
	while (node) {
		const text = node.nodeValue ?? "";
		const lower = text.toLowerCase();
		let index = lower.indexOf(needle);
		while (index >= 0) {
			const range = document.createRange();
			range.setStart(node, index);
			range.setEnd(node, index + needle.length);
			ranges.push(range);
			index = lower.indexOf(needle, index + needle.length);
		}
		node = walker.nextNode();
	}
	return ranges;
}

/** Removes both highlight layers; safe to call when the API is missing. */
export function clearSearchHighlights(): void {
	if (!highlightSupported()) return;
	CSS.highlights.delete(MATCH_HIGHLIGHT);
	CSS.highlights.delete(ACTIVE_HIGHLIGHT);
}

/**
 * Paints every mounted occurrence, marking the active one. Returns the active
 * range so the caller can scroll to the exact words, or undefined when the
 * active occurrence sits in an unmounted or folded part of the item — the
 * model can count matches the DOM cannot show (hidden tool-output lines,
 * text still streaming in), and the nearest painted range stands in for them.
 */
export function paintSearchHighlights(
	container: Element,
	query: string,
	active: TranscriptMatchPosition | undefined,
): Range | undefined {
	if (!highlightSupported()) return undefined;
	const ranges = query.trim() ? collectMatches(container, query) : [];
	CSS.highlights.set(MATCH_HIGHLIGHT, new Highlight(...ranges));
	const itemElement = active ? container.querySelector(`[data-item-id="${active.itemId}"]`) : null;
	let painted: Range | undefined;
	if (active && itemElement) {
		const inItem: Range[] = [];
		for (const range of ranges) {
			if (itemElement.contains(range.commonAncestorContainer.parentElement)) inItem.push(range);
		}
		if (inItem.length > 0) {
			painted = inItem[Math.min(active.localIndex, inItem.length - 1)];
			CSS.highlights.set(ACTIVE_HIGHLIGHT, new Highlight(painted));
		}
	}
	if (!painted) CSS.highlights.delete(ACTIVE_HIGHLIGHT);
	return painted;
}

/**
 * Keeps the paint current while the find bar is open.
 *
 * The query and active match ride along in refs on purpose: content changes
 * (streaming deltas, fold expansions, the mounted window widening on a jump)
 * arrive as DOM mutations, not as props, so one coalescing observer covers
 * them all and the effect itself stays out of the per-delta render path.
 */
export function useSearchHighlights(
	container: RefObject<Element | null>,
	query: string,
	active: TranscriptMatchPosition | undefined,
	navigateNonce: number,
): void {
	const queryRef = useRef(query);
	const activeRef = useRef(active);
	// The query and active match ride along in refs on purpose: content changes
	// (streaming deltas, fold expansions, the mounted window widening on a jump)
	// arrive as DOM mutations, not as props, so one coalescing observer covers
	// them all and the paint itself stays out of the per-delta render path.
	// The observer's closure must read the latest values, so the sync runs in
	// an effect ahead of the paint one below.
	useEffect(() => {
		queryRef.current = query;
		activeRef.current = active;
	}, [query, active]);
	// A navigation must land on the words, not only on the item. The nonce
	// marks "the user stepped"; the flag survives until a paint pass runs with
	// the target actually mounted, then is consumed exactly once.
	const pendingScroll = useRef(false);
	const lastNonce = useRef(navigateNonce);
	useEffect(() => {
		if (lastNonce.current !== navigateNonce) {
			lastNonce.current = navigateNonce;
			pendingScroll.current = true;
		}
	}, [navigateNonce]);

	useEffect(() => {
		const element = container.current;
		if (!element || !query.trim()) {
			clearSearchHighlights();
			return;
		}
		let timer: number | undefined;
		let cancelled = false;
		const paint = () => {
			if (cancelled) return;
			const painted = paintSearchHighlights(element, queryRef.current, activeRef.current);
			if (pendingScroll.current && painted) {
				pendingScroll.current = false;
				// The item jump retries its own centre-over-item scroll across the
				// next animation frames; landing on the words must come after those
				// settle, or a retry pulls the view back to the item's top and a
				// match deep inside a long message stays off screen.
				const target = painted.startContainer.parentElement;
				let frames = 0;
				const settle = () => {
					if (cancelled) return;
					if (frames++ < 4) {
						requestAnimationFrame(settle);
						return;
					}
					target?.scrollIntoView({ block: "center" });
				};
				requestAnimationFrame(settle);
			}
		};
		paint();
		const observer = new MutationObserver(() => {
			window.clearTimeout(timer);
			timer = window.setTimeout(paint, 120);
		});
		observer.observe(element, { childList: true, subtree: true, characterData: true });
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
			observer.disconnect();
			clearSearchHighlights();
		};
	}, [container, query, active?.itemId, active?.localIndex, navigateNonce]);
}
