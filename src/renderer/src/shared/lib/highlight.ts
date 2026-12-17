/**
 * highlight.js with only the languages a coding agent actually emits.
 *
 * Bundling highlight.js through a rehype plugin pulls in its whole "common"
 * grammar set (plus the lowlight wrapper); registering against the core keeps
 * the renderer bundle small. `xml` also covers HTML/JSX, `typescript` covers
 * TSX.
 */
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import hljs from "highlight.js/lib/core";
import { RenderCache } from "./render-cache";

const highlighted = new RenderCache<string>(64, 768 * 1024);

export function clearHighlightCache() {
	highlighted.clear();
}

const HIGHLIGHT_LANGUAGES = {
	bash,
	css,
	diff,
	go,
	javascript,
	json,
	markdown,
	python,
	rust,
	sql,
	typescript,
	xml,
	yaml,
};

for (const [name, language] of Object.entries(HIGHLIGHT_LANGUAGES)) {
	hljs.registerLanguage(name, language);
}

/**
 * Escaped, token-wrapped HTML for `source`, or `undefined` for an unknown
 * language. `hljs.highlight` escapes the source before wrapping it in `<span>`
 * elements, so assigning its output as HTML cannot inject markup.
 */
export function highlightCode(source: string, language: string, options?: { cache?: boolean }): string | undefined {
	if (!hljs.getLanguage(language)) return undefined;
	const useCache = options?.cache !== false;
	const key = useCache ? `${language}\0${source}` : "";
	if (useCache) {
		const hit = highlighted.get(key);
		if (hit !== undefined) return hit;
	}
	try {
		const html = hljs.highlight(source, { language, ignoreIllegals: true }).value;
		if (useCache) highlighted.put(key, html, 2 * (key.length + html.length));
		return html;
	} catch {
		return undefined;
	}
}
