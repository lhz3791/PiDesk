/**
 * Safe remark plugin that converts HTML `<img>` tags into standard MDAST
 * `image` nodes without enabling arbitrary raw HTML (`rehype-raw`).
 *
 * Only `<img>` tags (and `<p>`/`<div>` blocks containing only `<img>` tags)
 * are transformed; only `src`, `alt`, `title`, and numeric `width`/`height`
 * are extracted, so event handlers and other HTML tags remain safely escaped.
 */
import type { Plugin } from "unified";

interface MdastNode {
	type: string;
	value?: string;
	url?: string;
	alt?: string;
	title?: string | null;
	data?: { hProperties?: Record<string, string> };
	children?: MdastNode[];
}

const IMG_TAG = /<img\b((?:"[^"]*"|'[^']*'|[^>"'])*)\/?>/gi;
const ATTR_PAIR = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const SAFE_DIMENSION = /^\d+(?:\.\d+)?(?:px|%)?$/i;

function decodeBasicEntities(value: string): string {
	return value
		.replaceAll("&quot;", '"')
		.replaceAll("&#34;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&apos;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");
}

function parseDimension(raw: string | undefined): string | undefined {
	const trimmed = raw?.trim();
	if (!trimmed || !SAFE_DIMENSION.test(trimmed)) return undefined;
	return trimmed.replace(/px$/i, "");
}

function imageNodeFromAttrs(attrSource: string): MdastNode | null {
	const attrs: Record<string, string> = {};
	for (const match of attrSource.matchAll(ATTR_PAIR)) {
		const name = match[1]?.toLowerCase();
		const rawValue = match[2] ?? match[3] ?? match[4];
		if (name && rawValue !== undefined && !(name in attrs)) {
			attrs[name] = decodeBasicEntities(rawValue);
		}
	}
	const src = attrs.src?.trim();
	if (!src) return null;

	const hProperties: Record<string, string> = {};
	const width = parseDimension(attrs.width);
	const height = parseDimension(attrs.height);
	if (width) hProperties.width = width;
	if (height) hProperties.height = height;

	const node: MdastNode = {
		type: "image",
		url: src,
		alt: attrs.alt ?? "",
		title: attrs.title ?? null,
	};
	if (Object.keys(hProperties).length > 0) {
		node.data = { hProperties };
	}
	return node;
}

/**
 * Extracts `image` nodes only when the entire HTML fragment consists solely of
 * `<img>` tags (optionally wrapped in `<p>`/`<div>` with `<br>`/whitespace).
 */
function parseImagesOnlyHtml(raw: string): MdastNode[] | null {
	let body = raw.trim();
	const wrapped = /^<(?:p|div)\b[^>]*>([\s\S]*)<\/(?:p|div)>$/i.exec(body);
	if (wrapped) body = wrapped[1]!.trim();
	if (!body) return null;

	const images: MdastNode[] = [];
	let cursor = 0;
	for (const match of body.matchAll(IMG_TAG)) {
		const gap = body.slice(cursor, match.index);
		if (!/^(?:\s|<br\s*\/?>)*$/i.test(gap)) return null;
		const node = imageNodeFromAttrs(match[1] ?? "");
		if (!node) return null;
		images.push(node);
		cursor = (match.index ?? 0) + match[0].length;
	}
	const tail = body.slice(cursor);
	if (!images.length || !/^(?:\s|<br\s*\/?>)*$/i.test(tail)) return null;
	return images;
}

const PHRASING_PARENTS = new Set(["paragraph", "heading", "emphasis", "strong", "delete", "link", "tableCell"]);

function visit(parent: MdastNode): void {
	const children = parent.children;
	if (!Array.isArray(children)) return;
	const inline = PHRASING_PARENTS.has(parent.type);

	for (let index = 0; index < children.length; index += 1) {
		const child = children[index]!;
		if (child.type === "html" && typeof child.value === "string") {
			const images = parseImagesOnlyHtml(child.value);
			if (images) {
				if (inline) {
					children.splice(index, 1, ...images);
					index += images.length - 1;
				} else {
					children[index] = { type: "paragraph", children: images };
				}
				continue;
			}
		}
		visit(child);
	}
}

export const remarkHtmlImages: Plugin = () => (tree) => {
	visit(tree as MdastNode);
};
