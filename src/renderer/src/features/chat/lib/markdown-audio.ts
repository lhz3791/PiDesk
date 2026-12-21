/**
 * Classification, workspace path resolution and bounded preview caching for
 * audio embedded in assistant Markdown (`<audio>`, `[语音](voice.wav)`, or
 * `![语音](voice.wav)`).
 *
 * Remote `http(s)` URLs and inline `data:audio/...` URLs play directly. Local
 * workspace paths cannot be fetched from `tauri://localhost`, so they load as
 * base64 data URLs through the native `pi:files-preview` IPC.
 */
import type { FilePreview } from "@shared/protocol/types";
import { RenderCache } from "../../../shared/lib/render-cache";
import { classifyLocalPath, PROTOCOL_RELATIVE_HOST, resolveWorkspacePath } from "./markdown-local";

export type MarkdownAudioSource =
	| { kind: "remote"; url: string }
	| { kind: "data"; url: string }
	| { kind: "local"; path: string }
	| { kind: "invalid" };

const DATA_AUDIO_BASE64 =
	/^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*;base64,\s*[a-z0-9+/=%][a-z0-9+/=%\s]*$/i;
const AUDIO_EXTENSION = /\.(?:wav|mp3|ogg|oga|opus|m4a|aac|flac|weba)$/i;

function isSafeDataAudioUrl(value: string): boolean {
	return DATA_AUDIO_BASE64.test(value);
}

/** True when the URL path ends in a recognizable audio file extension. */
export function hasAudioExtension(value: string): boolean {
	const cut = value.search(/[?#]/);
	const bare = cut === -1 ? value : value.slice(0, cut);
	return AUDIO_EXTENSION.test(bare);
}

/** Classifies a Markdown audio `src` into remote, inline data, local path, or invalid. */
export function classifyMarkdownAudio(src: string | undefined): MarkdownAudioSource {
	const trimmed = src?.trim() ?? "";
	if (!trimmed) return { kind: "invalid" };
	if (/^https?:\/\//i.test(trimmed)) return { kind: "remote", url: trimmed };
	if (PROTOCOL_RELATIVE_HOST.test(trimmed)) return { kind: "remote", url: `https:${trimmed}` };
	if (isSafeDataAudioUrl(trimmed)) return { kind: "data", url: trimmed };
	return classifyLocalPath(trimmed);
}

/**
 * Whether a Markdown link or image target should render as an audio player.
 *
 * An explicit `<audio>` tag is always audio; plain links/images only switch to
 * the player when the URL names an audio file (or embeds `data:audio/...`), so
 * ordinary workspace file links keep their normal behavior.
 */
export function isAudioMarkdownTarget(src: string | undefined): boolean {
	const trimmed = src?.trim() ?? "";
	if (!trimmed) return false;
	const classified = classifyMarkdownAudio(trimmed);
	if (classified.kind === "invalid") return false;
	if (classified.kind === "data") return true;
	return hasAudioExtension(trimmed);
}

/** Resolves a local Markdown audio path into a workspace-relative path. */
export function resolveWorkspaceAudioPath(localPath: string, cwd: string | undefined): string | null {
	return resolveWorkspacePath(localPath, cwd);
}

export type MarkdownAudioLoad =
	{ status: "ready"; dataUrl: string } | { status: "too-large"; size: number } | { status: "failed" };

/** Bounded LRU for local workspace audio previews (misses are not cached so new recordings load). */
const previewCache = new RenderCache<string>(4, 32 * 1024 * 1024);
const pendingPreviews = new Map<string, Promise<MarkdownAudioLoad>>();

function cacheKey(cwd: string, path: string): string {
	return `${cwd}\0${path}`;
}

export function clearMarkdownAudioCache(): void {
	previewCache.clear();
}

export function getCachedMarkdownAudio(cwd: string, path: string): string | undefined {
	return previewCache.get(cacheKey(cwd, path));
}

type PreviewFetcher = (cwd: string, path: string) => Promise<FilePreview>;

/** Loads a workspace audio file once via `pi:files-preview`, deduping concurrent mounts. */
export function loadMarkdownAudio(
	cwd: string,
	path: string,
	fetchPreview?: PreviewFetcher,
): Promise<MarkdownAudioLoad> {
	const key = cacheKey(cwd, path);
	const cached = previewCache.get(key);
	if (cached !== undefined) return Promise.resolve({ status: "ready", dataUrl: cached });

	const inFlight = pendingPreviews.get(key);
	if (inFlight) return inFlight;

	const fetcher = fetchPreview ?? (typeof window !== "undefined" ? window.pi?.previewFile : undefined);
	if (!fetcher) return Promise.resolve({ status: "failed" });

	const request = Promise.resolve()
		.then(() => fetcher(cwd, path))
		.then((preview): MarkdownAudioLoad => {
			if (preview.kind === "audio" && preview.dataUrl) {
				previewCache.put(key, preview.dataUrl, preview.dataUrl.length);
				return { status: "ready", dataUrl: preview.dataUrl };
			}
			if (preview.kind === "too-large") return { status: "too-large", size: preview.size };
			return { status: "failed" };
		})
		.catch((): MarkdownAudioLoad => ({ status: "failed" }))
		.finally(() => {
			pendingPreviews.delete(key);
		});

	pendingPreviews.set(key, request);
	return request;
}
