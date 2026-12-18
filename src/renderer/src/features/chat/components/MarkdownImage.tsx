import { createContext, useContext, useEffect, useState } from "react";

import { usePiStore } from "../../../app/store";
import {
	classifyMarkdownImage,
	getCachedMarkdownImage,
	loadMarkdownImage,
	resolveWorkspaceImagePath,
} from "../lib/markdown-image";

/**
 * Overrides the workspace root used to resolve relative/local Markdown images.
 * Split panes and archived-session previews belong to their own workspace, so
 * they provide their `cwd` here instead of reading the active column's `cwd`.
 */
export const TranscriptCwdContext = createContext<string | undefined>(undefined);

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
	const key = `${cwd}\0${path}`;
	const cached = getCachedMarkdownImage(cwd, path);
	const [loaded, setLoaded] = useState<{ key: string; dataUrl: string | null } | undefined>(() =>
		cached !== undefined ? { key, dataUrl: cached } : undefined,
	);
	const dataUrl = cached !== undefined ? cached : loaded?.key === key ? loaded.dataUrl : undefined;

	const resolved = cached !== undefined || loaded?.key === key;
	useEffect(() => {
		if (resolved) return;
		let active = true;
		void loadMarkdownImage(cwd, path).then((next) => {
			if (active) setLoaded({ key, dataUrl: next });
		});
		return () => {
			active = false;
		};
	}, [cwd, key, path, resolved]);

	if (dataUrl) {
		return (
			<img src={dataUrl} alt={alt ?? ""} title={title} width={width} height={height} loading="lazy" decoding="async" />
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

	const classified = classifyMarkdownImage(src);
	if (classified.kind === "remote") {
		return (
			<img
				src={classified.url}
				alt={alt ?? ""}
				title={title}
				width={width}
				height={height}
				loading="lazy"
				decoding="async"
				referrerPolicy="no-referrer"
			/>
		);
	}
	if (classified.kind === "data") {
		return (
			<img
				src={classified.url}
				alt={alt ?? ""}
				title={title}
				width={width}
				height={height}
				loading="lazy"
				decoding="async"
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
