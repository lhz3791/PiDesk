import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { GitPanel } from "../src/renderer/src/features/workspace/components/GitPanel";

it("renders only the initial window of a long tree while counting all changes", () => {
	const changes = Array.from({ length: 500 }, (_, index) => ({
		path: `file-${index}.ts`,
		status: "modified" as const,
		staged: false,
		unstaged: true,
		additions: 1,
	}));
	const html = renderToStaticMarkup(
		createElement(GitPanel, { status: { root: "/w", branch: "main", changes }, unavailable: false, commits: [] }),
	);
	expect(html).toContain("+500");
	expect(html).toContain("file-0.ts");
	expect(html.match(/class="git-row"/g)?.length).toBeLessThan(100);
});
