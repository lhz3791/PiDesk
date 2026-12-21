import { useContext, useEffect, useState } from "react";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { formatFileSize } from "../../../shared/lib/file-size";
import { lastPathSegment } from "../../../shared/lib/path";
import { AudioPlayer } from "../../../shared/ui";
import {
	classifyMarkdownAudio,
	getCachedMarkdownAudio,
	loadMarkdownAudio,
	resolveWorkspaceAudioPath,
	type MarkdownAudioLoad,
} from "../lib/markdown-audio";
import { TranscriptCwdContext } from "./TranscriptCwdContext";

function LocalMarkdownAudio({
	cwd,
	path,
	label,
	title,
	fallbackLabel,
}: {
	cwd: string;
	path: string;
	label?: string;
	title?: string;
	fallbackLabel: string;
}) {
	const t = useT();
	const key = `${cwd}\0${path}`;
	const cached = getCachedMarkdownAudio(cwd, path);
	const [loaded, setLoaded] = useState<{ key: string; result: MarkdownAudioLoad } | undefined>(() =>
		cached !== undefined ? { key, result: { status: "ready", dataUrl: cached } } : undefined,
	);
	const result: MarkdownAudioLoad | undefined =
		cached !== undefined ? { status: "ready", dataUrl: cached } : loaded?.key === key ? loaded.result : undefined;
	const resolved = result !== undefined;

	useEffect(() => {
		if (resolved) return;
		let active = true;
		void loadMarkdownAudio(cwd, path).then((next) => {
			if (active) setLoaded({ key, result: next });
		});
		return () => {
			active = false;
		};
	}, [cwd, key, path, resolved]);

	if (result?.status === "ready") {
		return (
			<AudioPlayer
				src={result.dataUrl}
				label={label ?? lastPathSegment(path)}
				title={title}
				className="markdown-audio"
				ariaLabel={t("audio.playLabel")}
			/>
		);
	}
	if (result?.status === "too-large") {
		const message = t("audio.tooLarge", { size: formatFileSize(result.size) });
		return (
			<span className="markdown-audio" data-state="error" title={title ?? fallbackLabel}>
				<span className="hint">{label ? `${label} · ${message}` : message}</span>
			</span>
		);
	}
	if (result?.status === "failed") {
		return (
			<span className="hint" title={title ?? fallbackLabel}>
				{label || fallbackLabel}
			</span>
		);
	}
	return (
		<span className="markdown-audio" data-state="loading">
			<span className="hint">{label || t("audio.loading")}</span>
		</span>
	);
}

/**
 * Renders an audio clip referenced in assistant Markdown (`<audio>`, `[语音](clip.wav)`
 * or `![语音](clip.wav)`).
 *
 * Remote `http(s)` URLs and inline `data:audio/...` URLs play directly. Local paths
 * inside the session's workspace load through the native `pi:files-preview` IPC so
 * they work under the `tauri://localhost` origin without opening arbitrary host files.
 */
export function MarkdownAudio({ src, label, title }: { src?: string; label?: string; title?: string }) {
	const t = useT();
	const contextCwd = useContext(TranscriptCwdContext);
	const storeCwd = usePiStore((state) => (contextCwd === undefined ? state.cwd : ""));
	const cwd = contextCwd ?? storeCwd;
	const cleanLabel = label?.trim() || undefined;
	const cleanTitle = title?.trim() || undefined;

	const classified = classifyMarkdownAudio(src);
	if (classified.kind === "remote" || classified.kind === "data") {
		return (
			<AudioPlayer
				src={classified.url}
				label={cleanLabel}
				title={cleanTitle}
				className="markdown-audio"
				ariaLabel={t("audio.playLabel")}
			/>
		);
	}
	if (classified.kind === "local") {
		const resolved = resolveWorkspaceAudioPath(classified.path, cwd);
		if (cwd && resolved) {
			return (
				<LocalMarkdownAudio
					cwd={cwd}
					path={resolved}
					label={cleanLabel}
					title={cleanTitle}
					fallbackLabel={classified.path}
				/>
			);
		}
		return (
			<span className="hint" title={cleanTitle ?? classified.path}>
				{cleanLabel || classified.path}
			</span>
		);
	}
	return cleanLabel ? (
		<span className="hint" title={cleanTitle}>
			{cleanLabel}
		</span>
	) : null;
}
