/**
 * Theme palette.
 *
 * The light palette lives in `:root` (the default) and the dark palette is an
 * override on `html[data-theme="dark"]`. Both must define the same variables, or
 * a rule that is fine in one theme silently keeps the other theme's color.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../src/renderer/src/styles.css", import.meta.url)), "utf8");
const html = readFileSync(fileURLToPath(new URL("../src/renderer/index.html", import.meta.url)), "utf8");

function variables(selector: RegExp): Set<string> {
	const match = css.match(selector);
	expect(match, "missing palette block").not.toBeNull();
	const names = new Set<string>();
	for (const [, name] of match![1]!.matchAll(/(--[a-z0-9-]+):/g)) names.add(name!);
	return names;
}

const light = variables(/:root \{([\s\S]*?)\n\}/);
const dark = variables(/html\[data-theme="dark"\] \{([\s\S]*?)\n\}/);

describe("theme palette", () => {
	it("defines every theme variable in both palettes", () => {
		// Typography and geometry are shared by both palettes.
		const shared = new Set([
			"--font-caption",
			"--font-ui",
			"--font-body",
			"--mono",
			"--panel-header-height",
			"--sidebar-width",
			"--rightbar-width",
			"--resize-inset",
			"--scrollbar-size",
			"--button-radius",
		]);
		const lightOnly = [...light].filter((name) => !dark.has(name) && !shared.has(name));
		const darkOnly = [...dark].filter((name) => !light.has(name));
		expect(lightOnly).toEqual([]);
		expect(darkOnly).toEqual([]);
	});

	it("defaults to the light theme before any script runs", () => {
		expect(html).toContain('data-theme="light"');
	});

	it("does not hard-code colors outside the palette blocks", () => {
		const rest = css.slice(css.indexOf("color-scheme: dark;\n}") + "color-scheme: dark;\n}".length);
		expect(rest).not.toMatch(/#[0-9a-f]{3,8}\b/i);
		expect(rest).not.toMatch(/rgba?\(/i);
	});
});
