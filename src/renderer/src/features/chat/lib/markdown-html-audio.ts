/**
 * Safe remark plugin that converts HTML `<audio>` tags (with optional
 * `<source>` children) into custom MDAST nodes rendered by the audio player
 * component, without enabling arbitrary raw HTML (`rehype-raw`).
 *
 * Only `src` and `title` survive; event handlers, `autoplay` and other HTML
 * tags remain safely escaped. The player always renders its own controls.
 */
import type { Plugin } from "unified";

import { parseHtmlAttributes } from "./markdown-html-attrs";

interface MdastNode {
	type: string;
	value?: string;
	data?: { hName?: string; hProperties?: Record<string, unknown> };
	children?: MdastNode[];
}

const OPEN_AUDIO = /^<audio\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i;
const CLOSE_AUDIO = /<\/audio\s*>/i;
const SOURCE_TAG = /<source\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i;
const GAP = /^(?:\s|<br\s*\/?>)*/i;
const PHRASING_PARENTS = new Set(["paragraph", "heading", "emphasis", "strong", "delete", "link", "tableCell"]);

function audioNode(attrSource: string, inner: string): MdastNode | null {
	const attrs = parseHtmlAttributes(attrSource.replace(/\/\s*$/, ""));
	let src = attrs.src?.trim();
	if (!src && inner) {
		const sourceAttr = SOURCE_TAG.exec(inner)?.[1] ?? "";
		src = parseHtmlAttributes(sourceAttr.replace(/\/\s*$/, "")).src?.trim();
	}
	if (!src || /^(?:javascript|vbscript|blob):/i.test(src)) return null;

	const hProperties: Record<string, unknown> = { src };
	const title = attrs.title?.trim();
	if (title) hProperties.title = title;
	return { type: "markdownAudio", data: { hName: "audio", hProperties } };
}

/** Parses one complete `<audio ...>...</audio>` or self-closing `<audio ... />`. */
function parseSingleAudio(body: string, start: number): { node: MdastNode; end: number } | null {
	const open = OPEN_AUDIO.exec(body.slice(start));
	if (!open) return null;
	const attrSource = open[1] ?? "";
	const selfClosing = /\/\s*$/.test(attrSource);
	let end = start + open[0].length;
	let inner = "";
	if (!selfClosing) {
		const close = CLOSE_AUDIO.exec(body.slice(end));
		if (!close) return null;
		inner = body.slice(end, end + close.index);
		end += close.index + close[0].length;
	}
	const node = audioNode(attrSource, inner);
	return node ? { node, end } : null;
}

/**
 * Extracts audio nodes when an HTML fragment consists solely of `<audio>`
 * elements (optionally wrapped in `<p>`/`<div>` with `<br>`/whitespace).
 */
function parseAudioOnlyHtml(raw: string): MdastNode[] | null {
	let body = raw.trim();
	const wrapped = /^<(?:p|div)\b[^>]*>([\s\S]*)<\/(?:p|div)>$/i.exec(body);
	if (wrapped && /<audio\b/i.test(wrapped[1] ?? "")) body = wrapped[1]!.trim();
	if (!body) return null;

	const nodes: MdastNode[] = [];
	let cursor = 0;
	while (cursor < body.length) {
		const gap = GAP.exec(body.slice(cursor));
		cursor += gap ? gap[0].length : 0;
		if (cursor >= body.length) break;
		const parsed = parseSingleAudio(body, cursor);
		if (!parsed) return null;
		nodes.push(parsed.node);
		cursor = parsed.end;
	}
	return nodes.length > 0 ? nodes : null;
}

/**
 * Finds audio nodes starting at a raw `html` child. remark-parse emits a single
 * block node for multi-line/self-closing tags but splits inline tags into
 * sibling nodes (`<audio>`, `<source>`, fallback text, `</audio>`), so collect
 * siblings until the closing tag before giving up.
 */
function collectAudio(children: MdastNode[], index: number): { nodes: MdastNode[]; end: number } | null {
	const first = children[index]!.value ?? "";
	const direct = parseAudioOnlyHtml(first);
	if (direct) return { nodes: direct, end: index };
	if (!/<audio\b/i.test(first)) return null;

	let raw = first;
	for (let cursor = index + 1; cursor < children.length && cursor - index < 40; cursor += 1) {
		const sibling = children[cursor]!;
		if (sibling.type === "html" && typeof sibling.value === "string") raw += sibling.value;
		else if (sibling.type === "text" && typeof sibling.value === "string") raw += sibling.value;
		else break;
		if (!CLOSE_AUDIO.test(raw)) continue;
		const nodes = parseAudioOnlyHtml(raw);
		return nodes ? { nodes, end: cursor } : null;
	}
	return null;
}

function visit(parent: MdastNode): void {
	const children = parent.children;
	if (!Array.isArray(children)) return;
	const inline = PHRASING_PARENTS.has(parent.type);

	for (let index = 0; index < children.length; index += 1) {
		const child = children[index]!;
		if (child.type === "html" && typeof child.value === "string") {
			const collected = collectAudio(children, index);
			if (collected) {
				if (inline) {
					children.splice(index, collected.end - index + 1, ...collected.nodes);
					index += collected.nodes.length - 1;
				} else {
					children.splice(index, collected.end - index + 1, { type: "paragraph", children: collected.nodes });
				}
				continue;
			}
		}
		visit(child);
	}
}

export const remarkHtmlAudio: Plugin = () => (tree) => {
	visit(tree as MdastNode);
};
