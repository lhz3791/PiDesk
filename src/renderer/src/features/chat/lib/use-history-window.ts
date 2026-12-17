import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

// Stable page boundaries keep a new message from remounting every row. The
// tail stays live for streaming and instant jumps back to the bottom.
export const PAGE_SIZE = 10;
export const TAIL_PAGES = 2;
const ESTIMATED_PAGE_HEIGHT = PAGE_SIZE * 96;

interface Page {
	index: number;
	start: number;
	height?: number;
}

/** A search jump only needs the target and the preceding page for centring. */
export function historyPages(count: number, focusIndex: number, sizes: ReadonlyMap<number, number>): Page[] {
	const total = Math.ceil(count / PAGE_SIZE);
	const focus = Math.floor(focusIndex / PAGE_SIZE);
	return Array.from({ length: total }, (_, index) => {
		const pinned = index >= total - TAIL_PAGES || index === focus || index === focus - 1;
		// A zero marks a nearby page; a positive size reserves a folded page's
		// exact scroll range, even if it contains images or very tall code.
		const height = pinned ? 0 : (sizes.get(index) ?? ESTIMATED_PAGE_HEIGHT);
		return { index, start: index * PAGE_SIZE, height: height || undefined };
	});
}

export function useHistoryWindow(container: RefObject<HTMLElement | null>, count: number, focusIndex: number): Page[] {
	const [sizes, setSizes] = useState(() => new Map<number, number>());
	const anchor = useRef<{ page: HTMLElement; top: number } | null>(null);
	const pages = historyPages(count, focusIndex, sizes);
	const total = pages.length;

	useLayoutEffect(() => {
		const old = anchor.current;
		anchor.current = null;
		const root = container.current;
		if (!root || !old || !root.contains(old.page)) return;
		// Only compensate for a changed estimate above the reader, not for a
		// tool expanding below them or wheel movement during React's commit.
		const delta = old.page.getBoundingClientRect().top + root.scrollTop - old.top;
		if (Math.abs(delta) >= 1) root.scrollBy(0, delta);
	}, [container, sizes]);

	useEffect(() => {
		const root = container.current;
		if (!root || total <= TAIL_PAGES) return;
		const nodes = root.querySelectorAll<HTMLElement>("[data-history-page]");
		if (typeof IntersectionObserver === "undefined") {
			const timer = window.setTimeout(() => setSizes(new Map(Array.from(nodes, (_, i) => [i, 0]))), 0);
			return () => window.clearTimeout(timer);
		}
		const observer = new IntersectionObserver(
			(entries) => {
				const changes = new Map<number, number>();
				let before: HTMLElement | undefined;
				let top: number | undefined;
				for (const entry of entries) {
					const page = entry.target as HTMLElement;
					const index = Number(page.dataset.historyPage);
					if (!root.contains(page) || index >= total - TAIL_PAGES) continue;
					if (entry.isIntersecting) {
						changes.set(index, 0);
						if (page.dataset.folded && entry.boundingClientRect.bottom <= (top ??= root.getBoundingClientRect().top)) {
							before = page.nextElementSibling as HTMLElement | undefined;
						}
					} else if (
						!page.dataset.folded &&
						!page.contains(document.activeElement) &&
						entry.boundingClientRect.height
					) {
						changes.set(index, entry.boundingClientRect.height);
					}
				}
				if (!changes.size) return;
				if (before) anchor.current = { page: before, top: before.getBoundingClientRect().top + root.scrollTop };
				setSizes((previous) => {
					let next: Map<number, number> | undefined;
					for (const [index, height] of changes) {
						if (previous.get(index) !== height) (next ??= new Map(previous)).set(index, height);
					}
					return next ?? previous;
				});
			},
			{ root, rootMargin: "900px 0px" },
		);
		// Appending a page recreates the observer, so the old tail will be
		// observed precisely when it first becomes eligible for folding.
		for (let i = 0; i < total - TAIL_PAGES; i++) {
			const node = nodes[i];
			if (node) observer.observe(node);
		}
		return () => observer.disconnect();
	}, [container, total, focusIndex]);
	return pages;
}
