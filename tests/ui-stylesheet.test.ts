/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { css, walkRenderer } from "./helpers/layout";

describe("stylesheet hygiene", () => {
	it("keeps no custom property that nothing reads", () => {
		// A token declared for a rule that no longer exists is dead weight: it reads
		// as available styling vocabulary while changing it does nothing. Palette
		// variables may be declared twice (light and dark), so the check counts reads
		// through `var()` instead of declarations.
		const scripts = walkRenderer()
			.map((file) => readFileSync(file, "utf8"))
			.join("\n");
		const declared = [...css.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map(([, name]) => name!);
		const unread = [...new Set(declared)].filter((name) => {
			const escaped = name.replace(/-/g, "\\-");
			// In the stylesheet a read is `var(...)`; in a script it is the property
			// name as a string literal.
			const readInCss = new RegExp(`var\\(\\s*${escaped}\\s*[,)]`);
			const readInScript = new RegExp(`["']${escaped}["']`);
			return !readInCss.test(css) && !readInScript.test(scripts);
		});
		expect(unread).toEqual([]);
	});
});
