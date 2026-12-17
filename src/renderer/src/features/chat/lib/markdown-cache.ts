import type { Parser, Plugin } from "unified";
import { RenderCache } from "../../../shared/lib/render-cache";

const trees = new RenderCache<ReturnType<Parser>>(48, 2 * 1024 * 1024);

export function clearMarkdownCache() {
	trees.clear();
}

/** Keep only the settled Markdown parser result, never React elements, their
 * owner fibers or rendered HTML. The same GFM and URL policy runs on hits. */
export const cacheSettledMarkdown: Plugin = function () {
	const parse = this.parser;
	if (!parse) return;
	this.parser = (source, file) => {
		const cached = trees.get(source);
		if (cached) return structuredClone(cached);
		const tree = parse(source, file);
		// Estimate AST cost from input plus node/position records. Stop the
		// walk early for large tables or syntax-heavy documents.
		let cost = 2 * source.length;
		const count = (node: ReturnType<Parser>) => {
			cost += 320;
			if ("children" in node && Array.isArray(node.children)) {
				for (const child of node.children) {
					if (cost > 1024 * 1024) break;
					count(child);
				}
			}
		};
		count(tree);
		trees.put(source, tree, cost);
		return tree;
	};
};
