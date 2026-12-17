/**
 * Family nesting for the session rail.
 *
 * A fork is a separate file that names its parent in the header, so the family is
 * only visible when the rail draws it: newest first would otherwise scatter the
 * attempts of one prompt across the list. The rows come out flat — one per
 * session, forks indented a level under their parent — and families are ordered
 * by their newest activity, so a fork made today lifts its family to the top
 * instead of leaving it where the parent's own age put it. Pinned families go
 * above that recency order. A session whose parent is archived, deleted or in
 * another workspace has nothing to hold on to and stays a root, so no row is
 * ever lost to a missing link.
 */
import type { SessionSummary } from "@shared/protocol/types";

/** One rail row after family nesting. */
interface SessionListRow {
	session: SessionSummary;
	/** 0 for a session that started on its own; a fork sits one level under its parent. */
	depth: number;
	/** The row's parent, when the family is in the list; names the fork in the tooltip. */
	parent?: SessionSummary;
}

/**
 * Nests forks under the session they came from and orders the roots.
 *
 * The listing arrives newest first and roots keep that order per family: a
 * family is as new as its newest member, so a fork made today moves its whole
 * family up, while unrelated sessions stay where the listing put them. A pin on
 * any member — parent or fork — moves the whole family above the unpinned ones,
 * because a family split across the pin boundary would hide a fork under an
 * unpinned parent.
 */
export function sessionFamilyRows(sessions: readonly SessionSummary[], pinned?: Iterable<string>): SessionListRow[] {
	const byId = new Map<string, SessionSummary>();
	for (const session of sessions) if (!byId.has(session.id)) byId.set(session.id, session);

	const childrenOf = new Map<string, SessionSummary[]>();
	const roots: SessionSummary[] = [];
	for (const session of sessions) {
		const parentId = session.forkedFrom;
		if (!parentId || parentId === session.id || !byId.has(parentId)) {
			roots.push(session);
			continue;
		}
		const children = childrenOf.get(parentId);
		if (children) children.push(session);
		else childrenOf.set(parentId, [session]);
	}

	const pinnedPaths = pinned ? new Set(pinned) : null;
	// Walk the family down from its root: a pin on a fork must lift the parent it
	// hangs under, not just reorder one indented row.
	const familyPinned = (root: SessionSummary): boolean => {
		if (!pinnedPaths) return false;
		const stack = [root];
		while (stack.length > 0) {
			const current = stack.pop() as SessionSummary;
			if (pinnedPaths.has(current.path)) return true;
			stack.push(...(childrenOf.get(current.id) ?? []));
		}
		return false;
	};

	// The memo also stops a malformed parent chain that loops from recursing
	// forever; a looping chain never reaches a root and is handled below.
	const newest = new Map<string, number>();
	const newestOf = (session: SessionSummary, seen: Set<string>): number => {
		const known = newest.get(session.id);
		if (known !== undefined) return known;
		if (seen.has(session.id)) return Date.parse(session.modified) || 0;
		seen.add(session.id);
		let time = Date.parse(session.modified) || 0;
		for (const child of childrenOf.get(session.id) ?? []) time = Math.max(time, newestOf(child, seen));
		newest.set(session.id, time);
		return time;
	};

	// Pinned families first, then newest family first, so the rail's newest-first
	// read survives the nesting.
	const ordered = roots
		.map((session) => ({ session, time: newestOf(session, new Set()), pinned: familyPinned(session) }))
		.sort((a, b) => (a.pinned === b.pinned ? b.time - a.time : a.pinned ? -1 : 1));

	const emitted = new Set<string>();
	const rows: SessionListRow[] = [];
	const walk = (session: SessionSummary, depth: number, parent?: SessionSummary): void => {
		if (emitted.has(session.id)) return;
		emitted.add(session.id);
		rows.push({ session, depth, ...(parent ? { parent } : {}) });
		for (const child of childrenOf.get(session.id) ?? []) walk(child, depth + 1, session);
	};
	for (const { session } of ordered) walk(session, 0);

	// A parent chain that loops never reaches a root; showing the leftovers flat
	// beats dropping sessions from the rail.
	const leftovers = sessions.filter((session) => !emitted.has(session.id));
	for (const session of leftovers) rows.push({ session, depth: 0 });

	return rows;
}

/** Families shown under a project before the rest folds into its "show more". */
export const PROJECT_SESSION_PREVIEW_COUNT = 5;

interface VisibleSessionRows {
	rows: SessionListRow[];
	/** How many rows the group's show-more control would reveal. */
	hiddenCount: number;
}

/**
 * Splits the nested rows into the part that shows by default and the part that
 * folds. A family is never cut mid-way — a fork hidden under a visible parent
 * would read as a missing row — so folding works on whole families and keeps
 * their order. The session the user is looking at is never folded away: on a
 * fresh mount nothing has been expanded yet, and the open conversation must not
 * be the one row the rail hides.
 */
export function splitVisibleRows(
	rows: SessionListRow[],
	keepPath?: string,
	limit: number = PROJECT_SESSION_PREVIEW_COUNT,
): VisibleSessionRows {
	// Each root emits itself and its forks before the next root starts, so a
	// depth-0 row always opens a family and the runs are contiguous.
	const families: SessionListRow[][] = [];
	for (const row of rows) {
		if (row.depth === 0 || families.length === 0) families.push([row]);
		else families[families.length - 1].push(row);
	}
	if (families.length <= limit) return { rows, hiddenCount: 0 };

	const visible = new Set(families.slice(0, limit));
	if (keepPath) {
		const kept = families.find((family) => family.some((row) => row.session.path === keepPath));
		if (kept) visible.add(kept);
	}
	const keptRows = families.flatMap((family) => (visible.has(family) ? family : []));
	return { rows: keptRows, hiddenCount: rows.length - keptRows.length };
}
