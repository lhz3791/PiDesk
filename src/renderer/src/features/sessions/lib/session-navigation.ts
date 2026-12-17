export interface SessionVisit {
	workspace: string;
	path: string;
}

export interface SessionNavigation {
	visits: SessionVisit[];
	cursor: number;
}

export const EMPTY_NAVIGATION: SessionNavigation = { visits: [], cursor: -1 };

function matches(entry: SessionVisit | undefined, current: SessionVisit): boolean {
	return entry?.workspace === current.workspace && entry.path === current.path;
}

/** Move the cursor only after a successful open. A normal row click starts a
 * new branch even if the same path occurs elsewhere in the history. */
export function recordVisit(
	history: SessionNavigation,
	current: SessionVisit,
	requested?: SessionVisit,
): SessionNavigation {
	if (requested && matches(requested, current)) {
		const cursor = history.visits.indexOf(requested);
		if (cursor >= 0) return { ...history, cursor };
	}
	if (matches(history.visits[history.cursor], current)) return history;
	const visits = [...history.visits.slice(0, history.cursor + 1), current].slice(-100);
	return { visits, cursor: visits.length - 1 };
}

export function adjacentVisit(history: SessionNavigation, step: -1 | 1, available: (visit: SessionVisit) => boolean) {
	const { visits, cursor } = history;
	for (let i = cursor + step; i >= 0 && i < visits.length; i += step) {
		const visit = visits[i];
		if (visit && !matches(visits[cursor], visit) && available(visit)) return visit;
	}
	return undefined;
}
