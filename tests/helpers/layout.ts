import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));

/** The real stylesheet every layout contract reads. */
export const css = readFileSync(resolve(root, "src/renderer/src/styles.css"), "utf8");

/** Every TypeScript source under `dir`, for rules that live outside the stylesheet. */
export function walkRenderer(dir = resolve(root, "src/renderer/src")): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = resolve(dir, entry.name);
		if (entry.isDirectory()) return walkRenderer(path);
		return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
	});
}

/** Extracts a top-level rule body by selector, ignoring nested at-rules. */
export function rule(selector: string): string {
	const pattern = new RegExp(
		`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:,\\n[^,{}]+)*\\s*\\{([^}]*)\\}`,
		"m",
	);
	// Tree rows and lists share declarations. Prefer a dedicated rule when one exists.
	const matches = [...css.matchAll(new RegExp(pattern, "gm"))];
	const match =
		matches.find((entry) => css[entry.index - 1] !== "," && !entry[0].split("{")[0]!.includes(",")) ?? matches[0];
	expect(match, `missing CSS rule for ${selector}`).not.toBeNull();
	return match![2];
}

/** A media query can recur in several feature sections of the stylesheet. */
export function mediaBlock(query: string): string {
	const sections = css.split(`@media ${query}`).slice(1);
	expect(sections.length, `missing @media ${query}`).toBeGreaterThan(0);
	return sections
		.map((section) => {
			const open = section.indexOf("{");
			let depth = 0;
			for (let i = open; i < section.length; i++) {
				if (section[i] === "{") depth++;
				if (section[i] === "}" && --depth === 0) return section.slice(open, i + 1);
			}
			throw new Error(`unbalanced @media ${query}`);
		})
		.join("\n");
}
