import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "../src/renderer/src/features/chat/components/Markdown";
import { TranscriptCwdContext } from "../src/renderer/src/features/chat/components/MarkdownImage";
import {
	classifyMarkdownLink,
	isPreviewableFilePath,
	resolveLocalLinkTarget,
	toFileHref,
} from "../src/renderer/src/features/chat/lib/markdown-link";

describe("markdown link classification and resolution", () => {
	it("classifies external, local, sandbox, and unsafe link targets", () => {
		expect(classifyMarkdownLink("https://example.com/docs")).toEqual({
			kind: "external",
			url: "https://example.com/docs",
		});
		expect(classifyMarkdownLink("http://localhost:8080")).toEqual({
			kind: "external",
			url: "http://localhost:8080",
		});
		expect(classifyMarkdownLink("mailto:dev@example.com")).toEqual({
			kind: "external",
			url: "mailto:dev@example.com",
		});
		expect(classifyMarkdownLink("./docs/readme.md")).toEqual({
			kind: "local",
			path: "./docs/readme.md",
			explicitAbsolute: false,
		});
		expect(classifyMarkdownLink("/docs/readme.md")).toEqual({
			kind: "local",
			path: "/docs/readme.md",
			explicitAbsolute: false,
		});
		expect(classifyMarkdownLink("/home/lhz/proj/README.md")).toEqual({
			kind: "local",
			path: "/home/lhz/proj/README.md",
			explicitAbsolute: false,
		});
		expect(classifyMarkdownLink("D:\\proj\\README.md")).toEqual({
			kind: "local",
			path: "D:\\proj\\README.md",
			explicitAbsolute: true,
		});
		expect(classifyMarkdownLink("file:///home/lhz/proj/a%20b.glb")).toEqual({
			kind: "local",
			path: "/home/lhz/proj/a b.glb",
			explicitAbsolute: true,
		});
		expect(classifyMarkdownLink("file://localhost/mnt/data/model.glb")).toEqual({
			kind: "local",
			path: "/mnt/data/model.glb",
			explicitAbsolute: true,
		});
		expect(classifyMarkdownLink("sandbox:/mnt/data/Toki_07_Studio.glb")).toEqual({
			kind: "local",
			path: "/mnt/data/Toki_07_Studio.glb",
			explicitAbsolute: true,
		});
		expect(classifyMarkdownLink("sandbox:///mnt/data/Toki_07.zip")).toEqual({
			kind: "local",
			path: "/mnt/data/Toki_07.zip",
			explicitAbsolute: true,
		});
		expect(classifyMarkdownLink("sandbox://localhost/mnt/data/a.blend")).toEqual({
			kind: "local",
			path: "/mnt/data/a.blend",
			explicitAbsolute: true,
		});

		for (const bad of [
			"",
			"#section",
			"javascript:alert(1)",
			"data:text/html,<h1>x</h1>",
			"file://evil.host/share/x",
			"sandbox://evil.host/share/x",
			"sandbox:relative/path",
			"//attacker/share/x",
			"\\\\attacker\\share\\x",
		]) {
			expect(classifyMarkdownLink(bad), bad).toEqual({ kind: "invalid" });
		}
	});

	it("resolves relative, repo-root, cross-workspace, sandbox, and Windows paths safely", () => {
		const local = (path: string, explicitAbsolute = false) => ({ kind: "local" as const, path, explicitAbsolute });

		expect(resolveLocalLinkTarget(local("./docs/a.md"), "/home/lhz/proj")).toEqual({
			path: "/home/lhz/proj/docs/a.md",
			inCwd: true,
			isDirectoryHint: false,
		});
		expect(resolveLocalLinkTarget(local("output/"), "/home/lhz/proj")).toEqual({
			path: "/home/lhz/proj/output",
			inCwd: true,
			isDirectoryHint: true,
		});
		expect(resolveLocalLinkTarget(local("../outside.md"), "/home/lhz/proj")).toBeNull();
		expect(resolveLocalLinkTarget(local("/home/lhz/proj/src/index.ts"), "/home/lhz/proj")).toEqual({
			path: "/home/lhz/proj/src/index.ts",
			inCwd: true,
			isDirectoryHint: false,
		});
		expect(resolveLocalLinkTarget(local("/docs/a.md"), "/home/lhz/proj")).toEqual({
			path: "/home/lhz/proj/docs/a.md",
			inCwd: true,
			isDirectoryHint: false,
		});
		expect(resolveLocalLinkTarget(local("/home/lhz/other/README.md"), "/home/lhz/proj", ["/home/lhz/other"])).toEqual({
			path: "/home/lhz/other/README.md",
			inCwd: false,
			isDirectoryHint: false,
		});
		expect(resolveLocalLinkTarget(local("/mnt/data/Toki_07.zip", true), "/home/lhz/proj")).toEqual({
			path: "/mnt/data/Toki_07.zip",
			inCwd: false,
			isDirectoryHint: false,
		});
		expect(resolveLocalLinkTarget(local("/mnt/data/Toki_07.zip", false), "/home/lhz/proj")).toEqual({
			path: "/mnt/data/Toki_07.zip",
			inCwd: false,
			isDirectoryHint: false,
		});
		expect(resolveLocalLinkTarget(local("D:\\proj\\docs\\a.md", true), "d:\\proj")).toEqual({
			path: "d:\\proj\\docs\\a.md",
			inCwd: true,
			isDirectoryHint: false,
		});
		expect(resolveLocalLinkTarget(local("C:\\other\\a.md", true), "D:\\proj")).toEqual({
			path: "C:/other/a.md",
			inCwd: false,
			isDirectoryHint: false,
		});
	});

	it("distinguishes previewable files from binary deliverables and encodes file URIs", () => {
		for (const previewable of ["README.md", "src/app.ts", "preview.jpg", "README", "Makefile"]) {
			expect(isPreviewableFilePath(previewable), previewable).toBe(true);
		}
		for (const binary of ["Toki_07_Studio.glb", "Toki_07_Studio.blend", "Toki_07.zip", "report.pdf", "clip.mp4"]) {
			expect(isPreviewableFilePath(binary), binary).toBe(false);
		}

		expect(toFileHref("/mnt/data/my model #1.glb")).toBe("file:///mnt/data/my%20model%20%231.glb");
		expect(toFileHref("D:\\Games\\model #1.glb")).toBe("file:///D:/Games/model%20%231.glb");
	});
});

describe("markdown link rendering", () => {
	it("renders external, workspace-relative, and sandbox links while stripping unsafe hrefs", () => {
		const html = renderToStaticMarkup(
			createElement(
				TranscriptCwdContext.Provider,
				{ value: "/home/lhz/proj" },
				createElement(Markdown, {
					text: [
						"[docs](https://example.com/docs)",
						"[README](./README.md)",
						"[GLB](sandbox:/mnt/data/Toki_07_Studio.glb)",
						"[bad1](javascript:alert(1))",
						"[bad2](sandbox://evil.host/x)",
					].join("\n\n"),
				}),
			),
		);

		expect(html).toContain('<a href="https://example.com/docs">docs</a>');
		expect(html).toContain('<a href="file:///home/lhz/proj/README.md" title="/home/lhz/proj/README.md">README</a>');
		expect(html).toContain(
			'<a href="file:///mnt/data/Toki_07_Studio.glb" title="/mnt/data/Toki_07_Studio.glb">GLB</a>',
		);
		expect(html).toContain("<a>bad1</a>");
		expect(html).toContain("<a>bad2</a>");
		expect(html).not.toContain("javascript:alert");
		expect(html).not.toContain("evil.host");
	});
});
