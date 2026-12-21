import { createContext, useContext, useEffect, useState, type CSSProperties } from "react";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { formatFileSize } from "../../../shared/lib/file-size";
import { ZoomableImage } from "../../../shared/ui";
import {
	classifyMarkdownImage,
	getCachedMarkdownImage,
	loadMarkdownImage,
	resolveWorkspaceImagePath,
	type MarkdownImageLoad,
} from "../lib/markdown-image";
import { TranscriptCwdContext } from "./TranscriptCwdContext";

export { TranscriptCwdContext } from "./TranscriptCwdContext";

/** Marks images inside Markdown links so badges stay plain `<img>` instead of nesting `<button>` inside `<a>`. */
export const InsideMarkdownLinkContext = createContext(false);

function cssLength(raw: string | number | undefined): string | undefined {
	if (raw === undefined) return undefined;
	const value = String(raw).trim();
	if (/^\d+(?:\.\d+)?$/.test(value)) return `${value}px`;
	if (/^\d+(?:\.\d+)?(?:px|%)$/i.test(value)) return value;
	return undefined;
}

/**
 * Translates HTML `width`/`height` attributes into `maxWidth`/`maxHeight` caps
 * so `width: auto; height: auto;` preserves aspect ratio on tall images while
 * still honoring explicit badge heights (e.g. `height="24"`).
 */
function imageDimensionStyle(width?: string | number, height?: string | number): CSSProperties | undefined {
	const w = cssLength(width);
	const h = cssLength(height);
	if (!w && !h) return undefined;
	const style: CSSProperties = {};
	if (w) style.maxWidth = w.endsWith("%") ? w : `min(${w}, 100%)`;
	if (h) style.maxHeight = h.endsWith("%") ? h : `min(${h}, 70vh)`;
	return style;
}

function ImageElement({
	src,
	alt,
	title,
	width,
	height,
	remote,
	onError,
}: {
	src: string;
	alt?: string;
	title?: string;
	width?: string | number;
	height?: string | number;
	remote?: boolean;
	onError?: () => void;
}) {
	const insideLink = useContext(InsideMarkdownLinkContext);
	const imgStyle = imageDimensionStyle(width, height);
	const referrerPolicy = remote ? "no-referrer" : undefined;

	if (insideLink) {
		return (
			<img
				src={src}
				alt={alt ?? ""}
				title={title}
				width={width}
				height={height}
				style={imgStyle}
				loading="lazy"
				decoding="async"
				referrerPolicy={referrerPolicy}
				onError={onError}
			/>
		);
	}
	return (
		<ZoomableImage
			src={src}
			alt={alt ?? ""}
			title={title}
			className="markdown-image"
			width={width}
			height={height}
			imgStyle={imgStyle}
			referrerPolicy={referrerPolicy}
			onError={onError}
		/>
	);
}

function LocalMarkdownImage({
	cwd,
	path,
	alt,
	title,
	width,
	height,
	fallbackLabel,
}: {
	cwd: string;
	path: string;
	alt?: string;
	title?: string;
	width?: string | number;
	height?: string | number;
	fallbackLabel: string;
}) {
	const t = useT();
	const key = `${cwd}\0${path}`;
	const cached = getCachedMarkdownImage(cwd, path);
	const [loaded, setLoaded] = useState<{ key: string; result: MarkdownImageLoad } | undefined>(() =>
		cached !== undefined ? { key, result: { status: "ready", dataUrl: cached } } : undefined,
	);
	const result: MarkdownImageLoad | undefined =
		cached !== undefined ? { status: "ready", dataUrl: cached } : loaded?.key === key ? loaded.result : undefined;

	const resolved = result !== undefined;
	useEffect(() => {
		if (resolved) return;
		let active = true;
		void loadMarkdownImage(cwd, path).then((next) => {
			if (active) setLoaded({ key, result: next });
		});
		return () => {
			active = false;
		};
	}, [cwd, key, path, resolved]);

	if (result?.status === "ready") {
		return <ImageElement src={result.dataUrl} alt={alt} title={title} width={width} height={height} />;
	}
	if (result?.status === "too-large") {
		const message = t("image.tooLarge", { size: formatFileSize(result.size) });
		return (
			<span className="hint" data-state="error" title={title ?? fallbackLabel}>
				{alt ? `${alt} · ${message}` : message}
			</span>
		);
	}
	return (
		<span className="hint" title={title ?? fallbackLabel}>
			{alt || fallbackLabel}
		</span>
	);
}

/**
 * Renders an image referenced in assistant Markdown (`![alt](src)` or `<img ... />`).
 *
 * Remote `http(s)` URLs and inline `data:image/...` URLs render directly (with
 * `no-referrer` on remote URLs). Local paths inside the session's workspace are
 * read through the native `pi:files-preview` IPC so they work under the
 * `tauri://localhost` origin without opening arbitrary host files.
 */
export function MarkdownImage({
	src,
	alt,
	title,
	width,
	height,
}: {
	src?: string;
	alt?: string;
	title?: string;
	width?: string | number;
	height?: string | number;
}) {
	const contextCwd = useContext(TranscriptCwdContext);
	const storeCwd = usePiStore((state) => (contextCwd === undefined ? state.cwd : ""));
	const cwd = contextCwd ?? storeCwd;
	const [failedUrl, setFailedUrl] = useState<string | null>(null);

	const classified = classifyMarkdownImage(src);
	if (classified.kind === "remote" || classified.kind === "data") {
		if (failedUrl === classified.url) {
			return (
				<span className="hint" title={title ?? classified.url}>
					{alt || classified.url}
				</span>
			);
		}
		return (
			<ImageElement
				src={classified.url}
				alt={alt}
				title={title}
				width={width}
				height={height}
				remote={classified.kind === "remote"}
				onError={() => setFailedUrl(classified.url)}
			/>
		);
	}
	if (classified.kind === "local") {
		const resolved = resolveWorkspaceImagePath(classified.path, cwd);
		if (cwd && resolved) {
			return (
				<LocalMarkdownImage
					cwd={cwd}
					path={resolved}
					alt={alt}
					title={title}
					width={width}
					height={height}
					fallbackLabel={classified.path}
				/>
			);
		}
		return (
			<span className="hint" title={title ?? classified.path}>
				{alt || classified.path}
			</span>
		);
	}
	return alt ? (
		<span className="hint" title={title}>
			{alt}
		</span>
	) : null;
}
