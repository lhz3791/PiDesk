import type { SessionSummary } from "@shared/protocol/types";

/**
 * The session a workspace reopens: the most recently used one that holds a real
 * conversation.
 *
 * The listing is already newest-first and, since the rail only carries stored
 * conversations, every entry holds a message. The `messageCount` guard stays as a
 * belt-and-braces check on a caller that passes its own array (a test, or a
 * bootstrap built before the filter existed): opening on a blank transcript while
 * a real conversation sits beside it would look like the history was lost.
 */
export function latestSessionPath(listed: SessionSummary[]): string | undefined {
	return (listed.find((session) => session.messageCount > 0) ?? listed[0])?.path;
}
