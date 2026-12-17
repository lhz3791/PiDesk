import type { Locale } from "@shared/domain/settings";
import type { ProjectListing } from "./project-tree";
import { sessionTitle } from "./session-title";

/** Keep search independent of the rail's pinned families, preview limit and saved folds. */
export function sessionSearchRows(
	listings: readonly ProjectListing[],
	archive: boolean,
	activePath: string | undefined,
	activeTitle: string,
	locale: Locale,
) {
	return listings
		.flatMap(({ key, label, sessions, archivedSessions }) =>
			(archive ? archivedSessions : sessions).map((entry) => {
				const title = entry.path === activePath ? activeTitle : sessionTitle(entry, locale);
				return { key, label, entry, title, searchTitle: title.toLowerCase(), time: Date.parse(entry.modified) || 0 };
			}),
		)
		.sort((a, b) => b.time - a.time);
}

export function filterSessionTitles(rows: ReturnType<typeof sessionSearchRows>, query: string) {
	const needle = query.trim().toLowerCase();
	return needle ? rows.filter((row) => row.searchTitle.includes(needle)) : rows;
}
