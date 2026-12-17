/**
 * Line endings of an edited text file.
 *
 * A textarea hands its text back with LF only, so a file checked out with CRLF
 * would be rewritten end to end by the first one-line edit. Remembering the
 * ending on load and putting it back on save keeps git's diff to the line the
 * user actually changed.
 */
export type LineEnding = "\r\n" | "\n";

/** The ending the file already uses; the first line break decides. */
export function detectLineEnding(content: string): LineEnding {
	return content.includes("\r\n") ? "\r\n" : "\n";
}

/** A preview's text as the textarea holds it, so "dirty" means a real edit. */
export function toLineFeeds(content: string): string {
	return content.replace(/\r\n?/g, "\n");
}

/** The textarea's text written back with the file's own line endings. */
export function withLineEnding(content: string, ending: LineEnding): string {
	return ending === "\n" ? content : toLineFeeds(content).replace(/\n/g, "\r\n");
}
