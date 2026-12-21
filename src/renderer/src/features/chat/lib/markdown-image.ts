/**
 * Classification, workspace path resolution and bounded preview caching for
 * images embedded in assistant Markdown (`![alt](src)`).
 *
 * The WebView runs on `tauri://localhost`, so relative or absolute workspace
 * paths would 404 against the bundled UI assets unless loaded through the
 * native `pi:files-preview` command. Remote `http(s)` URLs and inline raster
 * `data:image/...;base64,...` URLs render directly.
 */
import { defaultUrlTransform, type UrlTransform } from "react-markdown";
import type { FilePreview } from "@shared/protocol/types";
import { RenderCache } from "../../../shared/lib/render-cache";
import { classifyLocalPath, PROTOCOL_RELATIVE_HOST, resolveWorkspacePath } from "./markdown-local";
import { classifyMarkdownAudio, isAudioMarkdownTarget } from "./markdown-audio";
import { classifyMarkdownLink } from "./markdown-link";

export type MarkdownImageSource =
	| { kind: "remote"; url: string }
	| { kind: "data"; url: string }
	| { kind: "local"; path: string }
	| { kind: "invalid" };

const DATA_IMAGE_BASE64 =
	/^data:image\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*;base64,\s*[a-z0-9+/=%][a-z0-9+/=%\s]*$/i;
const DATA_IMAGE_SVG = /^data:image\/svg\+xml(?:;[a-z0-9.+-]+(?:=[a-z0-9.+-]+)?)?,[\s\S]*\S[\s\S]*$/i;

function isSafeDataImageUrl(value: string): boolean {
	return DATA_IMAGE_BASE64.test(value) || DATA_IMAGE_SVG.test(value);
}

/** Classifies a Markdown image `src` into remote, inline data, local path, or invalid. */
export function classifyMarkdownImage(src: string | undefined): MarkdownImageSource {
	const trimmed = src?.trim() ?? "";
	if (!trimmed) return { kind: "invalid" };
	if (/^https?:\/\//i.test(trimmed)) return { kind: "remote", url: trimmed };
	if (PROTOCOL_RELATIVE_HOST.test(trimmed)) return { kind: "remote", url: `https:${trimmed}` };
	if (isSafeDataImageUrl(trimmed)) return { kind: "data", url: trimmed };
	return classifyLocalPath(trimmed);
}

/**
 * Custom `react-markdown` URL transform.
 *
 * `<a href>` preserves `http(s)`, `mailto:`, audio targets, and validated
 * local paths (`file://`, `sandbox:`, relative/absolute paths) while blocking
 * unsafe protocols (`javascript:`, `data:`, `blob:`, remote `file://host/...`,
 * and UNC network paths).
 * Image `src` attributes additionally preserve `file://`, `sandbox:`, Windows
 * drive paths, inline `data:image/...;base64,...` URLs and audio URLs (so
 * `![voice](clip.wav)` can reach the audio player).
 */
export const markdownUrlTransform: UrlTransform = (url, key, node) => {
	const trimmed = url.trim();
	if (key === "src" && node.tagName === "img") {
		if (classifyMarkdownImage(trimmed).kind !== "invalid" || isAudioMarkdownTarget(trimmed)) return trimmed;
		return "";
	}
	if (key === "src" && node.tagName === "audio") {
		return classifyMarkdownAudio(trimmed).kind === "invalid" ? "" : trimmed;
	}
	if (key === "href" && node.tagName === "a") {
		if (isAudioMarkdownTarget(trimmed)) return trimmed;
		return classifyMarkdownLink(trimmed).kind === "invalid" ? "" : trimmed;
	}
	return defaultUrlTransform(url);
};

/** Resolves a local Markdown image path into a workspace-relative path. */
export function resolveWorkspaceImagePath(localPath: string, cwd: string | undefined): string | null {
	return resolveWorkspacePath(localPath, cwd);
}

export type MarkdownImageLoad =
	{ status: "ready"; dataUrl: string } | { status: "too-large"; size: number } | { status: "failed" };

/** Bounded LRU for local workspace image previews (misses are not cached so newly created files load). */
const previewCache = new RenderCache<string>(24, 8 * 1024 * 1024);
const pendingPreviews = new Map<string, Promise<MarkdownImageLoad>>();

function cacheKey(cwd: string, path: string): string {
	return `${cwd}\0${path}`;
}

export function clearMarkdownImageCache(): void {
	previewCache.clear();
}

export function getCachedMarkdownImage(cwd: string, path: string): string | undefined {
	return previewCache.get(cacheKey(cwd, path));
}

type PreviewFetcher = (cwd: string, path: string) => Promise<FilePreview>;

/** Loads a workspace image once via `pi:files-preview`, deduping concurrent mounts. */
export function loadMarkdownImage(
	cwd: string,
	path: string,
	fetchPreview?: PreviewFetcher,
): Promise<MarkdownImageLoad> {
	const key = cacheKey(cwd, path);
	const cached = previewCache.get(key);
	if (cached !== undefined) return Promise.resolve({ status: "ready", dataUrl: cached });

	const inFlight = pendingPreviews.get(key);
	if (inFlight) return inFlight;

	const fetcher = fetchPreview ?? (typeof window !== "undefined" ? window.pi?.previewFile : undefined);
	if (!fetcher) return Promise.resolve({ status: "failed" });

	const request = Promise.resolve()
		.then(() => fetcher(cwd, path))
		.then((preview): MarkdownImageLoad => {
			if (preview.kind === "image" && preview.dataUrl) {
				previewCache.put(key, preview.dataUrl, preview.dataUrl.length);
				return { status: "ready", dataUrl: preview.dataUrl };
			}
			if (preview.kind === "too-large") return { status: "too-large", size: preview.size };
			return { status: "failed" };
		})
		.catch((): MarkdownImageLoad => ({ status: "failed" }))
		.finally(() => {
			pendingPreviews.delete(key);
		});

	pendingPreviews.set(key, request);
	return request;
}
