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

export type MarkdownImageSource =
	| { kind: "remote"; url: string }
	| { kind: "data"; url: string }
	| { kind: "local"; path: string }
	| { kind: "invalid" };

const DATA_IMAGE_BASE64 =
	/^data:image\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*;base64,\s*[a-z0-9+/=%][a-z0-9+/=%\s]*$/i;
const DATA_IMAGE_SVG = /^data:image\/svg\+xml(?:;[a-z0-9.+-]+(?:=[a-z0-9.+-]+)?)?,[\s\S]+$/i;
const WINDOWS_DRIVE_PATH = /^[a-zA-Z]:[\\/]/;
const URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PROTOCOL_RELATIVE_HOST = /^\/\/(?:localhost|[^/\s]+\.[^/\s]+)(?:[/:?#]|$)/i;

function isSafeDataImageUrl(value: string): boolean {
	return DATA_IMAGE_BASE64.test(value) || DATA_IMAGE_SVG.test(value);
}

/** Strips `?query` and `#hash` from a Markdown local path and decodes percent-escapes. */
function cleanLocalPath(raw: string): string {
	const cut = raw.search(/[?#]/);
	const bare = cut === -1 ? raw : raw.slice(0, cut);
	try {
		return decodeURIComponent(bare);
	} catch {
		return bare;
	}
}

/** Converts a `file://` URI into a filesystem path (POSIX or Windows drive). */
function pathFromFileUri(uri: string): string | null {
	const withoutScheme = uri.slice("file://".length);
	let path: string;
	if (withoutScheme.startsWith("/")) {
		path = withoutScheme;
	} else if (withoutScheme.toLowerCase().startsWith("localhost/")) {
		path = withoutScheme.slice("localhost".length);
	} else {
		// Reject remote UNC/host file URIs such as `file://evil.host/share/x.png`.
		return null;
	}
	const decoded = cleanLocalPath(path);
	// `file:///D:/foo/bar.png` carries a leading slash before the Windows drive letter.
	if (/^\/[a-zA-Z]:[\\/]/.test(decoded)) return decoded.slice(1);
	return decoded;
}

/** Classifies a Markdown image `src` into remote, inline data, local path, or invalid. */
export function classifyMarkdownImage(src: string | undefined): MarkdownImageSource {
	const trimmed = src?.trim() ?? "";
	if (!trimmed) return { kind: "invalid" };
	if (/^https?:\/\//i.test(trimmed)) return { kind: "remote", url: trimmed };
	if (PROTOCOL_RELATIVE_HOST.test(trimmed)) return { kind: "remote", url: `https:${trimmed}` };
	if (isSafeDataImageUrl(trimmed)) return { kind: "data", url: trimmed };
	if (/^file:\/\//i.test(trimmed)) {
		const path = pathFromFileUri(trimmed);
		return path ? { kind: "local", path } : { kind: "invalid" };
	}
	if (WINDOWS_DRIVE_PATH.test(trimmed)) {
		const path = cleanLocalPath(trimmed);
		return path ? { kind: "local", path } : { kind: "invalid" };
	}
	// Reject any other explicit URI scheme (`javascript:`, `data:text/html`, `blob:`, etc.).
	const colon = trimmed.indexOf(":");
	const slash = trimmed.search(/[\\/]/);
	if (URI_SCHEME.test(trimmed) && (slash === -1 || colon < slash)) {
		return { kind: "invalid" };
	}
	const path = cleanLocalPath(trimmed);
	return path ? { kind: "local", path } : { kind: "invalid" };
}

/**
 * Custom `react-markdown` URL transform.
 *
 * Links keep the default sanitizer (blocking `javascript:`, `data:`, etc.).
 * Image `src` attributes additionally preserve `file://`, Windows drive paths,
 * and inline `data:image/...;base64,...` URLs so `MarkdownImage` can handle them.
 */
export const markdownUrlTransform: UrlTransform = (url, key, node) => {
	if (key === "src" && node.tagName === "img") {
		const trimmed = url.trim();
		return classifyMarkdownImage(trimmed).kind === "invalid" ? "" : trimmed;
	}
	return defaultUrlTransform(url);
};

/** Collapses `.` and `..` segments; returns null if `..` climbs above the root. */
function normalizeSegments(raw: string): string[] | null {
	const out: string[] = [];
	for (const part of raw.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (out.length === 0) return null;
			out.pop();
		} else {
			out.push(part);
		}
	}
	return out;
}

/**
 * Resolves a local Markdown image path into a clean workspace-relative path
 * suitable for `window.pi.previewFile(cwd, relativePath)`.
 *
 * Returns `null` when the path escapes the workspace or cannot be mapped into `cwd`.
 */
export function resolveWorkspaceImagePath(localPath: string, cwd: string | undefined): string | null {
	const rootRaw = cwd?.trim().replaceAll("\\", "/").replace(/\/+$/, "");
	const targetRaw = localPath.trim().replaceAll("\\", "/");
	if (!rootRaw || !targetRaw) return null;

	// Windows absolute path (`D:/proj/docs/a.png`).
	if (/^[a-zA-Z]:\//.test(targetRaw)) {
		if (!/^[a-zA-Z]:\//.test(rootRaw)) return null;
		const targetDrive = targetRaw.slice(0, 2).toLowerCase();
		const rootDrive = rootRaw.slice(0, 2).toLowerCase();
		if (targetDrive !== rootDrive) return null;
		const targetParts = normalizeSegments(targetRaw.slice(3));
		const rootParts = normalizeSegments(rootRaw.slice(3));
		if (!targetParts || !rootParts || targetParts.length <= rootParts.length) return null;
		for (let i = 0; i < rootParts.length; i += 1) {
			if (targetParts[i]!.toLowerCase() !== rootParts[i]!.toLowerCase()) return null;
		}
		return targetParts.slice(rootParts.length).join("/");
	}

	// POSIX absolute path (`/home/user/proj/docs/a.png`) or repo-root Markdown path (`/docs/a.png`).
	if (targetRaw.startsWith("/")) {
		const targetParts = normalizeSegments(targetRaw.slice(1));
		if (!targetParts || targetParts.length === 0) return null;
		if (rootRaw.startsWith("/")) {
			const rootParts = normalizeSegments(rootRaw.slice(1));
			if (
				rootParts &&
				targetParts.length > rootParts.length &&
				rootParts.every((segment, index) => targetParts[index] === segment)
			) {
				return targetParts.slice(rootParts.length).join("/");
			}
		}
		// Treat `/docs/a.png` as a repo-root-relative path (standard README convention);
		// the native `files.rs` handler strictly anchors reads inside `cwd`.
		return targetParts.join("/");
	}

	// Relative path (`./docs/a.png`, `docs/../assets/a.png`).
	const relativeParts = normalizeSegments(targetRaw);
	if (!relativeParts || relativeParts.length === 0) return null;
	return relativeParts.join("/");
}

/** Bounded LRU for local workspace image previews (misses are not cached so newly created files load). */
const previewCache = new RenderCache<string>(24, 8 * 1024 * 1024);
const pendingPreviews = new Map<string, Promise<string | null>>();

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
export function loadMarkdownImage(cwd: string, path: string, fetchPreview?: PreviewFetcher): Promise<string | null> {
	const key = cacheKey(cwd, path);
	const cached = previewCache.get(key);
	if (cached !== undefined) return Promise.resolve(cached);

	const inFlight = pendingPreviews.get(key);
	if (inFlight) return inFlight;

	const fetcher = fetchPreview ?? (typeof window !== "undefined" ? window.pi?.previewFile : undefined);
	if (!fetcher) return Promise.resolve(null);

	const request = Promise.resolve()
		.then(() => fetcher(cwd, path))
		.then((preview) => {
			const dataUrl = preview.kind === "image" && preview.dataUrl ? preview.dataUrl : null;
			if (dataUrl) previewCache.put(key, dataUrl, dataUrl.length);
			return dataUrl;
		})
		.catch(() => null)
		.finally(() => {
			pendingPreviews.delete(key);
		});

	pendingPreviews.set(key, request);
	return request;
}
