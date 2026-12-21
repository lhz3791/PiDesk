import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Markdown } from "../src/renderer/src/features/chat/components/Markdown";
import { TranscriptCwdContext } from "../src/renderer/src/features/chat/components/MarkdownImage";
import { FilePreviewBody } from "../src/renderer/src/features/viewer/components/FilePane";
import {
	classifyMarkdownAudio,
	clearMarkdownAudioCache,
	getCachedMarkdownAudio,
	hasAudioExtension,
	isAudioMarkdownTarget,
	loadMarkdownAudio,
	resolveWorkspaceAudioPath,
} from "../src/renderer/src/features/chat/lib/markdown-audio";
import { formatAudioTime } from "../src/renderer/src/shared/ui";

const SAMPLE_WAV = "data:audio/wav;base64,UklGRg==";

afterEach(() => {
	clearMarkdownAudioCache();
});

describe("markdown audio classification and path resolution", () => {
	it("classifies remote, inline data, local and unsafe audio sources", () => {
		expect(classifyMarkdownAudio("https://example.com/a.mp3")).toEqual({
			kind: "remote",
			url: "https://example.com/a.mp3",
		});
		expect(classifyMarkdownAudio("http://localhost:8080/voice.wav")).toEqual({
			kind: "remote",
			url: "http://localhost:8080/voice.wav",
		});
		expect(classifyMarkdownAudio("//cdn.example.com/a.mp3")).toEqual({
			kind: "remote",
			url: "https://cdn.example.com/a.mp3",
		});
		expect(classifyMarkdownAudio(SAMPLE_WAV)).toEqual({ kind: "data", url: SAMPLE_WAV });
		expect(classifyMarkdownAudio("./generated/%E8%AF%AD%E9%9F%B3.wav?download=1")).toEqual({
			kind: "local",
			path: "./generated/语音.wav",
		});
		expect(classifyMarkdownAudio("file:///home/lhz/proj/generated/voice.mp3")).toEqual({
			kind: "local",
			path: "/home/lhz/proj/generated/voice.mp3",
		});
		expect(classifyMarkdownAudio("D:\\proj\\generated\\voice.wav")).toEqual({
			kind: "local",
			path: "D:\\proj\\generated\\voice.wav",
		});
		expect(classifyMarkdownAudio("javascript:alert(1)")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownAudio("data:text/html;base64,PHNjcmlwdD4=")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownAudio("data:audio/wav;base64,  ")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownAudio("file://evil.host/share/a.wav")).toEqual({ kind: "invalid" });
		expect(classifyMarkdownAudio("")).toEqual({ kind: "invalid" });
	});

	it("detects audio targets by extension or data URL without touching other links", () => {
		expect(hasAudioExtension("voice.wav")).toBe(true);
		expect(hasAudioExtension("./generated/music.MP3?token=1#t=3")).toBe(true);
		expect(hasAudioExtension("song.ogg#t=12")).toBe(true);
		expect(hasAudioExtension("voice.weba")).toBe(true);
		expect(hasAudioExtension("clip.webm")).toBe(false);
		expect(hasAudioExtension("notes.md")).toBe(false);
		expect(isAudioMarkdownTarget("https://example.com/tts.wav")).toBe(true);
		expect(isAudioMarkdownTarget("https://example.com/video.webm")).toBe(false);
		expect(isAudioMarkdownTarget(SAMPLE_WAV)).toBe(true);
		expect(isAudioMarkdownTarget("https://example.com/page")).toBe(false);
		expect(isAudioMarkdownTarget("javascript:alert(1).wav")).toBe(false);
	});

	it("maps workspace-local audio paths into relative paths and rejects escapes", () => {
		expect(resolveWorkspaceAudioPath("./generated/voice.wav", "/home/lhz/proj")).toBe("generated/voice.wav");
		expect(resolveWorkspaceAudioPath("/home/lhz/proj/generated/music.mp3", "/home/lhz/proj")).toBe(
			"generated/music.mp3",
		);
		expect(resolveWorkspaceAudioPath("/generated/voice.wav", "/home/lhz/proj")).toBe("generated/voice.wav");
		expect(resolveWorkspaceAudioPath("../outside.wav", "/home/lhz/proj")).toBeNull();
		expect(
			resolveWorkspaceAudioPath("D:\\Gamespace\\flash-delivery\\generated\\voice.wav", "d:\\gamespace\\flash-delivery"),
		).toBe("generated/voice.wav");
		expect(resolveWorkspaceAudioPath("C:\\Windows\\chime.wav", "D:\\Gamespace\\flash-delivery")).toBeNull();
	});

	it("deduplicates in-flight local audio previews and distinguishes oversized files", async () => {
		let calls = 0;
		const fetcher = vi.fn(async () => {
			calls += 1;
			return { kind: "audio" as const, path: "generated/voice.wav", dataUrl: SAMPLE_WAV, size: 6 };
		});
		const [first, second] = await Promise.all([
			loadMarkdownAudio("/home/lhz/proj", "generated/voice.wav", fetcher),
			loadMarkdownAudio("/home/lhz/proj", "generated/voice.wav", fetcher),
		]);
		expect(first).toEqual({ status: "ready", dataUrl: SAMPLE_WAV });
		expect(second).toEqual({ status: "ready", dataUrl: SAMPLE_WAV });
		expect(calls).toBe(1);
		expect(getCachedMarkdownAudio("/home/lhz/proj", "generated/voice.wav")).toBe(SAMPLE_WAV);

		const large = await loadMarkdownAudio("/home/lhz/proj", "generated/huge.wav", async () => ({
			kind: "too-large",
			path: "generated/huge.wav",
			size: 30 * 1024 * 1024,
		}));
		expect(large).toEqual({ status: "too-large", size: 30 * 1024 * 1024 });
		expect(getCachedMarkdownAudio("/home/lhz/proj", "generated/huge.wav")).toBeUndefined();

		const missing = await loadMarkdownAudio("/home/lhz/proj", "generated/missing.wav", async () => ({
			kind: "binary",
			path: "generated/missing.wav",
			size: 0,
		}));
		expect(missing).toEqual({ status: "failed" });
	});
});

describe("markdown audio rendering", () => {
	it("renders audio links, images, and <audio> tags including cached local files", async () => {
		await loadMarkdownAudio("/home/lhz/proj", "generated/voice.wav", async () => ({
			kind: "audio",
			path: "generated/voice.wav",
			dataUrl: SAMPLE_WAV,
			size: 6,
		}));
		const html = renderToStaticMarkup(
			createElement(
				TranscriptCwdContext.Provider,
				{ value: "/home/lhz/proj" },
				createElement(Markdown, {
					text: [
						"[语音消息](./generated/voice.wav)",
						"![语音](./generated/voice.wav)",
						'<audio controls src="./generated/voice.wav"></audio>',
						"[远程](https://example.com/a.mp3)",
						'<audio src="https://example.com/b.ogg" controls></audio>',
						'前 <audio controls>\n  <source src="https://example.com/c.mp3" type="audio/mpeg">\n  fallback\n</audio> 后',
						`![内联](${SAMPLE_WAV})`,
						"[普通](./docs/readme.md)",
					].join("\n\n"),
				}),
			),
		);
		expect(html).toContain('class="audio-player markdown-audio"');
		expect(html).toContain('data-titled="true"');
		expect(html).toContain('class="audio-player-body"');
		expect(html).toContain('class="audio-player-meta"');
		expect(html).toContain('class="audio-player-controls"');
		expect(html).toContain('role="group"');
		expect(html).toContain('aria-label="播放音频"');
		expect(html).toContain('preload="auto"');
		expect(html).toContain('preload="metadata"');
		expect(html).toContain('src="data:audio/wav;base64,UklGRg=="');
		expect(html).toContain('class="audio-player-toggle"');
		expect(html).toContain('class="audio-player-scrubber"');
		expect(html).toContain('class="audio-player-rail"');
		expect(html).toContain('class="audio-player-fill"');
		expect(html).toContain('class="audio-player-thumb"');
		expect(html).toContain('type="range"');
		// Native media controls caused a stuck spinner in WebKitGTK; the row is ours.
		expect(html).not.toContain('controls=""');
		expect(html).toContain("语音消息");
		expect(html).toContain('src="https://example.com/a.mp3"');
		expect(html).toContain('src="https://example.com/b.ogg"');
		expect(html).toContain('src="https://example.com/c.mp3"');
		// Fallback text inside <audio> is dropped instead of leaking as escaped markup.
		expect(html).not.toContain("fallback");
		// Ordinary links stay links and never emit a player.
		expect(html).toContain(
			'<a href="file:///home/lhz/proj/docs/readme.md" title="/home/lhz/proj/docs/readme.md">普通</a>',
		);
		expect(html).not.toContain('src="./generated/voice.wav"');
	});

	it("handles block multi-node <audio>, unquoted sources, formatted labels, bare autolinks, and data URLs", async () => {
		await loadMarkdownAudio("/home/lhz/proj", "generated/voice.wav", async () => ({
			kind: "audio",
			path: "generated/voice.wav",
			dataUrl: SAMPLE_WAV,
			size: 6,
		}));
		const html = renderToStaticMarkup(
			createElement(
				TranscriptCwdContext.Provider,
				{ value: "/home/lhz/proj" },
				createElement(Markdown, {
					text: [
						'<audio controls>\n\n<source src="https://example.com/d.mp3">\n\n</audio>',
						"<audio controls>\n<source src=./generated/voice.wav/>\n</audio>",
						'<audio src="https://example.com/t.mp3" title="旁白"></audio>',
						"[**格式化标签**](./generated/voice.wav)",
						"https://example.com/bare.mp3",
						`[](${SAMPLE_WAV})`,
					].join("\n\n"),
				}),
			),
		);
		expect(html).toContain('src="https://example.com/d.mp3"');
		expect(html).not.toContain("&lt;source");
		expect(html).not.toContain("&lt;/audio&gt;");
		expect(html).toContain('src="https://example.com/t.mp3"');
		expect(html).toContain("旁白");
		expect(html).toContain("格式化标签");
		expect(html).toContain('src="https://example.com/bare.mp3"');
		expect(html).not.toContain(
			'data-titled="true"><span class="audio-player-head"><span class="audio-player-label" title="https://example.com/bare.mp3">',
		);
		expect(html).not.toContain('<span class="audio-player-label" title="https://example.com/bare.mp3">');
		expect(html).not.toContain(`class="audio-player-label" title="${SAMPLE_WAV}"`);
		expect(html).not.toContain(`>${SAMPLE_WAV}<`);
		// Local unquoted self-closing <source src=./generated/voice.wav/> resolved to the cached wav.
		const sampleMatches = html.match(/src="data:audio\/wav;base64,UklGRg=="/g) ?? [];
		expect(sampleMatches.length).toBe(3);
	});

	it("keeps untitled players compact without a metadata header", () => {
		const html = renderToStaticMarkup(
			createElement(Markdown, {
				text: "https://example.com/bare.mp3",
			}),
		);
		expect(html).toContain('class="audio-player markdown-audio"');
		expect(html).toContain('class="audio-player-body"');
		expect(html).toContain('class="audio-player-controls"');
		expect(html).not.toContain('data-titled="true"');
		expect(html).not.toContain('class="audio-player-meta"');
	});

	it("blocks unsafe audio protocols and strips event handlers", () => {
		const html = renderToStaticMarkup(
			createElement(Markdown, {
				text: [
					"[bad](javascript:alert(1).wav)",
					'<audio src="javascript:alert(1)" controls></audio>',
					'<audio src="https://example.com/a.mp3" controls onplay="alert(1)"></audio>',
				].join("\n\n"),
			}),
		);
		// Unsafe schemes never become an attribute; the raw tag stays escaped text.
		expect(html).not.toMatch(/src="javascript:/);
		expect(html).not.toContain("onplay=");
		expect(html).toContain('src="https://example.com/a.mp3"');
	});

	it("formats clip times for the transport row", () => {
		expect(formatAudioTime(0)).toBe("0:00");
		expect(formatAudioTime(6.08)).toBe("0:06");
		expect(formatAudioTime(125.9)).toBe("2:05");
		expect(formatAudioTime(3661)).toBe("1:01:01");
		expect(formatAudioTime(Number.NaN)).toBe("0:00");
	});

	it("allows media sources in both Tauri and renderer CSP", () => {
		const tauriConf = readFileSync(fileURLToPath(new URL("../src-tauri/tauri.conf.json", import.meta.url)), "utf8");
		const indexHtml = readFileSync(fileURLToPath(new URL("../src/renderer/index.html", import.meta.url)), "utf8");
		expect(tauriConf).toMatch(/media-src 'self' data: blob: https: http:;/);
		expect(indexHtml).toMatch(/media-src 'self' data: blob: https: http:;/);
	});
});

describe("audio file viewer", () => {
	it("plays audio previews inline from the data URL the main process built", () => {
		const html = renderToStaticMarkup(
			createElement(FilePreviewBody, {
				preview: { kind: "audio", path: "/w/voice.wav", dataUrl: SAMPLE_WAV, size: 6 },
			}),
		);
		expect(html).toContain('class="audio-player viewer-audio"');
		expect(html).toContain('preload="auto"');
		expect(html).toContain('src="data:audio/wav;base64,UklGRg=="');
		expect(html).not.toContain('controls=""');
	});
});
