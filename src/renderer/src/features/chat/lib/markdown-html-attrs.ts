/**
 * Minimal HTML attribute parser for the safe Markdown HTML subset.
 *
 * Only attribute names and unquoted/quoted values are read; event handlers are
 * never copied to rendered elements by the callers, which whitelist attributes.
 */
const ATTR_PAIR = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

export function decodeBasicEntities(value: string): string {
	return value
		.replaceAll("&quot;", '"')
		.replaceAll("&#34;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&apos;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");
}

/** Reads the first occurrence of each attribute; boolean attributes map to "". */
export function parseHtmlAttributes(attrSource: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	for (const match of attrSource.matchAll(ATTR_PAIR)) {
		const name = match[1]?.toLowerCase();
		const rawValue = match[2] ?? match[3] ?? match[4];
		if (name && !(name in attrs)) {
			attrs[name] = rawValue === undefined ? "" : decodeBasicEntities(rawValue);
		}
	}
	return attrs;
}
