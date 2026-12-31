import type { GitCommit } from "@shared/protocol/types";

export const GIT_LOG_PAGE_SIZE = 50;

/**
 * Merges a freshly fetched first page into existing commit history.
 * When HEAD is unchanged and extra pages are already loaded, keep them so
 * background/focus refreshes do not collapse the user's scroll position.
 */
export function mergeInitialCommitPage(
	prevCommits: readonly GitCommit[],
	prevHasMore: boolean,
	page: readonly GitCommit[] | null,
): { commits: GitCommit[]; hasMore: boolean } {
	if (!page) return { commits: [], hasMore: false };
	const firstPage = page.slice(0, GIT_LOG_PAGE_SIZE);
	const firstHasMore = page.length > GIT_LOG_PAGE_SIZE;
	if (firstPage.length > 0 && prevCommits.length > firstPage.length && prevCommits[0]?.hash === firstPage[0]?.hash) {
		return { commits: [...prevCommits], hasMore: prevHasMore };
	}
	return { commits: firstPage, hasMore: firstHasMore };
}

/** Appends a subsequent commit page, deduplicating by hash. */
export function appendCommitPage(
	prevCommits: readonly GitCommit[],
	page: readonly GitCommit[],
): { commits: GitCommit[]; hasMore: boolean } {
	const seen = new Set(prevCommits.map((commit) => commit.hash));
	const added = page.slice(0, GIT_LOG_PAGE_SIZE).filter((commit) => !seen.has(commit.hash));
	return {
		commits: added.length > 0 ? prevCommits.concat(added) : [...prevCommits],
		hasMore: page.length > GIT_LOG_PAGE_SIZE && added.length > 0,
	};
}
