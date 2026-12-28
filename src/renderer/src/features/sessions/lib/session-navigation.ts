import type { SessionSummary } from "@shared/protocol/types";

import { projectListings } from "./project-tree";

const RECENT_LIMIT = 10;

export interface SessionVisit {
	workspace: string;
	path: string;
}

export interface SessionNavigation {
	current?: SessionVisit;
	/** Oldest to newest, including successful arrow switches. */
	recent: SessionVisit[];
	/** Keep the order fixed while stepping through previously read sessions. */
	order: SessionVisit[];
}

export const EMPTY_NAVIGATION: SessionNavigation = { recent: [], order: [] };

function matches(entry: SessionVisit | undefined, current: SessionVisit): boolean {
	return entry?.workspace === current.workspace && entry.path === current.path;
}

export function recordVisit(
	history: SessionNavigation,
	current: SessionVisit | undefined,
	requested?: SessionVisit,
): SessionNavigation {
	// An untouched composer can return to conversations without taking a slot.
	if (!current) return { recent: history.recent, order: history.recent };
	if (matches(history.current, current)) return history;

	const recent = [...history.recent.filter((entry) => !matches(entry, current)), current].slice(-RECENT_LIMIT);
	const order = matches(requested, current) ? history.order : recent;
	return { current, recent, order };
}

export interface SessionTarget extends SessionVisit {
	label: string;
	row: SessionSummary;
}

type NavigationSource = Parameters<typeof projectListings>[0] & {
	blankSessionPath?: string;
	runningSessions: Record<string, boolean>;
	finishedSessions: Record<string, boolean>;
};

function neighbors(targets: SessionTarget[], current?: SessionVisit) {
	const index = targets.findIndex((target) => matches(current, target));
	if (index < 0) return { back: targets.at(-1), forward: targets[0] };
	return { back: targets[index - 1], forward: targets[index + 1] };
}

export function sessionTargets(history: SessionNavigation, source: NavigationSource) {
	const recentPaths = new Set(history.order.map((entry) => entry.path));
	const available = new Map<string, SessionTarget>();
	for (const { key, label, sessions, active } of projectListings(source)) {
		// Switching to a reserved path can create a new session, even when a stale row still exists.
		const blank = active ? source.blankSessionPath : source.workspaces[key]?.blankSessionPath;
		for (const row of sessions) {
			const { path } = row;
			if (!path || path === blank || row.messageCount <= 0) continue;
			if (!source.runningSessions[path] && !source.finishedSessions[path] && !recentPaths.has(path)) continue;
			// A provisional row can have a count but still show the new-session placeholder.
			if (!row.name?.trim() && !row.firstMessage.trim()) continue;
			available.set(path, { workspace: key, path, label, row });
		}
	}

	// Activity belongs to the whole sidebar, even for sessions never visited in
	// this window. Event order stays stable when a streaming row changes its date.
	const marked = (marks: Record<string, boolean>) => {
		const targets: SessionTarget[] = [];
		for (const path of Object.keys(marks)) {
			const target = available.get(path);
			if (target && marks[path]) targets.push(target);
		}
		return targets;
	};
	const unread = marked(source.finishedSessions);
	if (unread.length) return { priority: "unread", ...neighbors(unread, history.current) } as const;
	const running = marked(source.runningSessions);
	if (running.length) return { priority: "running", ...neighbors(running, history.current) } as const;

	const read: SessionTarget[] = [];
	for (const visit of history.order) {
		const target = available.get(visit.path);
		if (target && target.workspace === visit.workspace) read.push(target);
	}
	return { priority: "read", ...neighbors(read, history.current) } as const;
}
