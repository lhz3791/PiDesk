import { useEffect, useMemo, useState, type RefObject } from "react";

import type { SessionTreePayload } from "@shared/domain/session-tree";

const PAGE_SIZE = 24;

/** Reserve the space of unopened single-line rows. Expanded steps only occur
 * on visited pages, which stay mounted for keyboard focus and exact heights. */
export function outlinePages(tree: SessionTreePayload, visited: ReadonlySet<number>, canObserve = true) {
	const { rows, leafId } = tree;
	const current = Math.max(
		0,
		rows.findIndex((row) => row.id === leafId),
	);
	return Array.from({ length: Math.ceil(rows.length / PAGE_SIZE) }, (_, page) => {
		const start = page * PAGE_SIZE;
		const end = Math.min(rows.length, start + PAGE_SIZE);
		const folded = canObserve && !visited.has(start) && Math.abs(page - Math.floor(current / PAGE_SIZE)) > 1;
		let height = 0;
		if (folded) {
			// Match .history-row min-height and the extra margin before a prompt.
			for (let index = start; index < end; index++) {
				height += index > 0 && rows[index]?.kind === "user" ? 34 : 30;
			}
		}
		return { start, end, folded, height };
	});
}

export function useOutlinePages(container: RefObject<HTMLElement | null>, tree: SessionTreePayload) {
	const [visited, setVisited] = useState(() => new Set<number>());
	const pages = useMemo(
		() => outlinePages(tree, visited, typeof IntersectionObserver !== "undefined"),
		[tree, visited],
	);
	useEffect(() => {
		const root = container.current;
		if (!root) return;
		const placeholders = root.querySelectorAll<HTMLElement>("[data-outline-page]");
		if (!placeholders.length) return;
		const observer = new IntersectionObserver(
			(entries) => {
				const nearby = entries.filter((entry) => entry.isIntersecting);
				if (!nearby.length) return;
				for (const entry of nearby) observer.unobserve(entry.target);
				setVisited((previous) => {
					const next = new Set(previous);
					for (const entry of nearby) next.add(Number((entry.target as HTMLElement).dataset.outlinePage));
					return next;
				});
			},
			{ root, rootMargin: "640px 0px" },
		);
		for (const node of placeholders) observer.observe(node);
		return () => observer.disconnect();
	}, [container, tree]);
	return pages;
}
