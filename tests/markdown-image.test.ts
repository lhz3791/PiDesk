import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Markdown } from "../src/renderer/src/features/chat/components/Markdown";
import { TranscriptCwdContext } from "../src/renderer/src/features/chat/components/MarkdownImage";
import {
	classifyMarkdownImage,
	clearMarkdownImageCache,
	getCachedMarkdownImage,
	loadMarkdownImage,
	resolveWorkspaceImagePath,
} from "../src/renderer/src/features/chat/lib/markdown-image";
import { imagesOfContent } from "../src/renderer/src/features/chat/lib/transcript";

const SAMPLE_PNG = "data:image/png;base64,iVBORw0KGgo=";

afterEach(() => {
	clearMarkdownImageCache();
});

describe("markdown image classification and path resolution", () => {
	it("classifies remote, inline data, local, and unsafe image sources", () => {
		expect(classifyMarkdownImage("https://example.com/a.png")).toEqual({
			kind: "remote",
			url: "https://example.com/a.png",
		});
		expect(classifyMarkdownImage("http://localhost:8080/a.png")).toEqual({
			kind: "remote",
			url: "http://localhost:8080/a.png",
		});
		expect(classifyMarkdownImage("//cdn.example.com/a.png")).toEqual({
			kind: "remote",
			url: "https://cdn.example.com/a.png",
		});
		expect(classifyMarkdownImage(SAMPLE_PNG)).toEqual({ kind: "data", url: SAMPLE_PNG });
		expect(classifyMarkdownImage("data:image/svg+xml;charset=utf-8;base64,PHN2Zy8+")).toEqual({
			kind: "data",
			url: "data:image/svg+xml;charset=utf-8;base64,PHN2Zy8+",
		});
		expect(classifyMarkdownImage("data:image/svg+xml;utf8,%3Csvg/%3E")).toEqual({
			kind: "data",
			url: "data:image/svg+xml;utf8,%3Csvg/%3E",
		});
		expect(classifyMarkdownImage("./docs/%E6%8E%A5%E5%8D%95.png?raw=1#center")).toEqual({
			kind: "local",
			path: "./docs/接单.png",
		});
		expect(classifyMarkdownImage("file:///home/lhz/proj/docs/a.png")).toEqual({
			kind: "local",
			path: "/home/lhz/proj/docs/a.png",
		});
		expect(classifyMarkdownImage("file:///D:/Gamespace/flash-delivery/docs/a.png")).toEqual({
			kind: "local",
			path: "D:/Gamespace/flash-delivery/docs/a.png",
		});
		expect(classifyMarkdownImage("D:\\Gamespace\\flash-delivery\\docs\\a.png")).toEqual({
			kind: "local",
			path: "D:\\Gamespace\\flash-delivery\\docs\\a.png",
		});
		expect(classifyMarkdownImage("sandbox:/mnt/data/Toki_07_Preview.jpg")).toEqual({
			kind: "local",
			path: "/mnt/data/Toki_07_Preview.jpg",
		});
		expect(classifyMarkdownImage("sandbox://evil.host/a.png")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("//attacker/share/a.png")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("\\\\attacker\\share\\a.png")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("javascript:alert(1)")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("data:text/html;base64,PHNjcmlwdD4=")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("data:image/png;base64,   ")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("data:image/svg+xml,   ")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("file://evil.host/share/a.png")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownImage("")).toEqual({ kind: "invalid" });
	});

	it("maps workspace-local paths into relative paths and rejects escapes", () => {
		expect(resolveWorkspaceImagePath("./docs/lobby.png", "/home/lhz/proj")).toBe("docs/lobby.png");
		expect(resolveWorkspaceImagePath("docs/../assets/lobby.png", "/home/lhz/proj")).toBe("assets/lobby.png");
		expect(resolveWorkspaceImagePath("/home/lhz/proj/docs/lobby.png", "/home/lhz/proj")).toBe("docs/lobby.png");
		expect(resolveWorkspaceImagePath("/docs/lobby.png", "/home/lhz/proj")).toBe("docs/lobby.png");
		expect(resolveWorkspaceImagePath("/mnt/data/Toki_07_Preview.jpg", "/home/lhz/proj")).toBe(
			"/mnt/data/Toki_07_Preview.jpg",
		);
		expect(resolveWorkspaceImagePath("../outside.png", "/home/lhz/proj")).toBeNull();
		expect(
			resolveWorkspaceImagePath("D:\\Gamespace\\flash-delivery\\docs\\lobby.png", "d:\\gamespace\\flash-delivery"),
		).toBe("docs/lobby.png");
		expect(resolveWorkspaceImagePath("C:\\Windows\\win.png", "D:\\Gamespace\\flash-delivery")).toBeNull();
		expect(resolveWorkspaceImagePath("D:\\Other\\lobby.png", "D:\\Gamespace\\flash-delivery")).toBeNull();
	});

	it("deduplicates in-flight local image previews and caches only hits", async () => {
		let calls = 0;
		const fetcher = vi.fn(async () => {
			calls += 1;
			return { kind: "image" as const, path: "docs/lobby.png", dataUrl: SAMPLE_PNG, size: 12 };
		});
		const [first, second] = await Promise.all([
			loadMarkdownImage("/home/lhz/proj", "docs/lobby.png", fetcher),
			loadMarkdownImage("/home/lhz/proj", "docs/lobby.png", fetcher),
		]);
		expect(first).toEqual({ status: "ready", dataUrl: SAMPLE_PNG });
		expect(second).toEqual({ status: "ready", dataUrl: SAMPLE_PNG });
		expect(calls).toBe(1);
		expect(getCachedMarkdownImage("/home/lhz/proj", "docs/lobby.png")).toBe(SAMPLE_PNG);

		const large = await loadMarkdownImage("/home/lhz/proj", "docs/huge.png", async () => ({
			kind: "too-large",
			path: "docs/huge.png",
			size: 12 * 1024 * 1024,
		}));
		expect(large).toEqual({ status: "too-large", size: 12 * 1024 * 1024 });
		expect(getCachedMarkdownImage("/home/lhz/proj", "docs/huge.png")).toBeUndefined();

		const missFetcher = vi.fn(async () => ({ kind: "binary" as const, path: "docs/missing.png", size: 0 }));
		expect(await loadMarkdownImage("/home/lhz/proj", "docs/missing.png", missFetcher)).toEqual({ status: "failed" });
		expect(getCachedMarkdownImage("/home/lhz/proj", "docs/missing.png")).toBeUndefined();
	});
});

describe("markdown image rendering and CSP", () => {
	it("renders remote and inline data images directly and keeps unsafe protocols blocked", () => {
		const html = renderToStaticMarkup(
			createElement(Markdown, {
				text: [
					"![接单大厅](https://example.com/lobby.png)",
					`![inline](${SAMPLE_PNG})`,
					"![bad](javascript:alert(1))",
					"[bad](javascript:alert(1))",
				].join("\n\n"),
			}),
		);
		expect(html).toContain('src="https://example.com/lobby.png"');
		expect(html).toContain('alt="接单大厅"');
		expect(html).toContain('class="zoomable-image markdown-image"');
		expect(html).toContain('referrerPolicy="no-referrer"');
		expect(html).toContain(`src="${SAMPLE_PNG}"`);
		expect(html).not.toContain("javascript:alert");
	});

	it("keeps linked badge images as plain img tags instead of nesting a zoom button inside a link", () => {
		const html = renderToStaticMarkup(
			createElement(Markdown, {
				text: "[![badge](https://example.com/b.png)](https://example.com)",
			}),
		);
		expect(html).toContain('<a href="https://example.com">');
		expect(html).toContain('src="https://example.com/b.png"');
		expect(html).not.toContain("zoomable-image");
	});

	it("renders cached workspace images via TranscriptCwdContext and avoids broken relative img tags", async () => {
		await loadMarkdownImage("/home/lhz/proj", "docs/lobby.png", async () => ({
			kind: "image",
			path: "docs/lobby.png",
			dataUrl: SAMPLE_PNG,
			size: 12,
		}));
		const cachedHtml = renderToStaticMarkup(
			createElement(
				TranscriptCwdContext.Provider,
				{ value: "/home/lhz/proj" },
				createElement(Markdown, { text: "![接单大厅](./docs/lobby.png)\n\n![未加载](./docs/missing.png)" }),
			),
		);
		expect(cachedHtml).toContain(`src="${SAMPLE_PNG}"`);
		expect(cachedHtml).toContain('alt="接单大厅"');
		// Unloaded local paths must not emit a raw `<img src="./docs/missing.png">` that 404s on tauri://localhost.
		expect(cachedHtml).not.toContain('src="./docs/missing.png"');
		expect(cachedHtml).toContain("未加载");
	});

	it("renders HTML <img> tags safely (block, inline, wrapped) while escaping other HTML", async () => {
		await loadMarkdownImage("/home/lhz/proj", "build/icons/128x128.png", async () => ({
			kind: "image",
			path: "build/icons/128x128.png",
			dataUrl: SAMPLE_PNG,
			size: 12,
		}));
		const html = renderToStaticMarkup(
			createElement(
				TranscriptCwdContext.Provider,
				{ value: "/home/lhz/proj" },
				createElement(Markdown, {
					text: [
						'<img src="build/icons/128x128.png" alt="PiDesk 128px 图标" width="128" onerror="alert(1)" />',
						'行内 <img src="https://example.com/badge.png" alt="a > b" height="24"> 图标',
						'<p align="center"><img src="data:image/png;base64,iVBORw0KGgo=" alt="center" width="64px" /></p>',
						'<p><img src="https://example.com/one.png" alt="one" /></p>\n<p><img src="https://example.com/two.png" alt="two" /></p>',
						'<p><img src="https://example.com/a.png" /><script>alert(1)</script></p>',
						"<script>alert(2)</script>",
					].join("\n\n"),
				}),
			),
		);
		expect(html).toContain(`src="${SAMPLE_PNG}"`);
		expect(html).toContain('alt="PiDesk 128px 图标"');
		expect(html).toContain('width="128"');
		expect(html).toContain('src="https://example.com/badge.png"');
		expect(html).toContain('alt="a &gt; b"');
		expect(html).toContain('height="24"');
		expect(html).toContain("max-height:min(24px, 70vh)");
		expect(html).toContain('src="https://example.com/one.png"');
		expect(html).toContain('src="https://example.com/two.png"');
		expect(html).toContain('alt="center"');
		expect(html).toContain('width="64"');
		expect(html).not.toContain("onerror");
		expect(html).not.toContain("<script>");
	});

	it("allows remote https/http images in both Tauri and renderer CSP", () => {
		const tauriConf = readFileSync(fileURLToPath(new URL("../src-tauri/tauri.conf.json", import.meta.url)), "utf8");
		const indexHtml = readFileSync(fileURLToPath(new URL("../src/renderer/index.html", import.meta.url)), "utf8");
		expect(tauriConf).toMatch(/img-src 'self' data: blob: https: http:;/);
		expect(indexHtml).toMatch(/img-src 'self' data: blob: https: http:;/);
	});

	it("ignores malformed image blocks without data or a valid image mimeType", () => {
		expect(
			imagesOfContent([
				{ type: "image", data: "", mimeType: "image/png" },
				{ type: "image", mimeType: "image/png" },
				{ type: "image", data: "abc" },
				{ type: "image", data: "abc", mimeType: "text/html" },
				{ type: "image", data: "abc", mimeType: "application/octet-stream" },
				{ type: "image", data: "abc", mimeType: "image/png" },
			]),
		).toEqual([{ type: "image", data: "abc", mimeType: "image/png" }]);
	});
});
