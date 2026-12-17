/**
 * Helpers for pi's message content values.
 *
 * The main process reads them from session files and the renderer from the RPC
 * event stream; both need the same extraction rules, so the implementation lives
 * here instead of being copied into each process.
 */

/**
 * Joins the text blocks of a message content value.
 *
 * `separator` differs by caller: the transcript renders blocks as paragraphs,
 * while the session listing folds them into a one-line preview.
 */
export function textOfContent(content: unknown, separator = "\n"): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) => {
			if (block && typeof block === "object") {
				const typed = block as { type?: string; text?: string };
				if (typed.type === "text" && typeof typed.text === "string") return typed.text;
			}
			return "";
		})
		.filter(Boolean)
		.join(separator);
}
