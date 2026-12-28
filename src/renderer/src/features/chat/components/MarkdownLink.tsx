import { isValidElement, useContext, type ReactNode } from "react";

import { errorMessage } from "@shared/domain/errors";

import { isMobileRemote } from "../../../app/bridge-mobile";
import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { isAudioMarkdownTarget } from "../lib/markdown-audio";
import { classifyMarkdownLink, isPreviewableFilePath, resolveLocalLinkTarget, toFileHref } from "../lib/markdown-link";
import { MarkdownAudio } from "./MarkdownAudio";
import { InsideMarkdownLinkContext, TranscriptCwdContext } from "./MarkdownImage";

/** Text label of a link whose target is an audio file. */
function linkLabel(children: ReactNode): string | undefined {
	if (typeof children === "string" || typeof children === "number") return String(children).trim() || undefined;
	if (Array.isArray(children)) {
		const parts = children.map((child) => linkLabel(child)).filter(Boolean);
		return parts.length > 0 ? parts.join(" ") : undefined;
	}
	if (isValidElement<{ children?: ReactNode }>(children)) return linkLabel(children.props.children);
	return undefined;
}

/**
 * Renders an anchor in assistant Markdown.
 *
 * Audio targets become inline players, external `http(s)`/`mailto:` links open
 * through the OS opener, and assistant HTML links open in a dedicated WebView.
 * Other local paths keep their workspace viewer or native opener.
 */
export function MarkdownLink({
	href,
	children,
	previewHtml,
}: {
	href?: string;
	children?: ReactNode;
	previewHtml?: boolean;
}) {
	const t = useT();
	const contextCwd = useContext(TranscriptCwdContext);
	const storeCwd = usePiStore((state) => (contextCwd === undefined ? state.cwd : ""));
	const cwd = contextCwd ?? storeCwd;

	// Audio links (`[语音](clip.wav)`) become inline players instead of a
	// navigation target the WebView cannot load from `tauri://localhost`.
	if (isAudioMarkdownTarget(href)) {
		const trimmedHref = href?.trim();
		const isDataUrl = Boolean(trimmedHref && /^data:/i.test(trimmedHref));
		const label = linkLabel(children);
		// Autolinked bare URLs use the URL as their text; don't print it twice.
		// Never leak inline `data:` URLs into titles.
		return (
			<MarkdownAudio
				src={href}
				label={label === trimmedHref ? undefined : label}
				title={isDataUrl ? undefined : trimmedHref}
			/>
		);
	}

	const target = classifyMarkdownLink(href);
	if (target.kind === "external") {
		return (
			<a
				href={target.url}
				onClick={(event) => {
					event.preventDefault();
					void window.pi.openPath(target.url).catch((error: unknown) => {
						usePiStore.getState().pushNotice("error", errorMessage(error));
					});
				}}
			>
				<InsideMarkdownLinkContext.Provider value={true}>{children}</InsideMarkdownLinkContext.Provider>
			</a>
		);
	}

	if (target.kind === "local") {
		const resolved = resolveLocalLinkTarget(target, cwd);
		const mobile = isMobileRemote();
		const html = previewHtml && resolved?.inCwd && !resolved.isDirectoryHint && /\.html?$/i.test(resolved.path);
		return (
			<a
				target={html && !mobile ? "_blank" : undefined}
				href={resolved ? toFileHref(resolved.path) : undefined}
				title={html ? t(mobile ? "viewer.download" : "html.preview") + "\n" + resolved.path : resolved?.path}
				onClick={(event) => {
					event.preventDefault();
					const store = usePiStore.getState();
					const openWorkspaces = Object.values(store.workspaces).map((workspace) => workspace.cwd);
					const liveTarget = resolveLocalLinkTarget(target, cwd, openWorkspaces);
					if (!liveTarget) return;
					if (html && liveTarget.inCwd && cwd) {
						const suffix = href?.trim().match(/[?#].*$/)?.[0] ?? "";
						const open =
							mobile || event.shiftKey
								? window.pi.openPath(liveTarget.path)
								: window.pi.openHtmlPreview(cwd, liveTarget.path, suffix);
						void open.catch((error: unknown) => {
							usePiStore.getState().pushNotice("error", errorMessage(error));
						});
						return;
					}
					if (
						liveTarget.inCwd &&
						cwd &&
						cwd === store.cwd &&
						!liveTarget.isDirectoryHint &&
						isPreviewableFilePath(liveTarget.path)
					) {
						if (store.previewPath !== liveTarget.path) store.openPreview(liveTarget.path);
						return;
					}
					void window.pi.openPath(liveTarget.path).catch((error: unknown) => {
						usePiStore.getState().pushNotice("error", errorMessage(error));
					});
				}}
			>
				<InsideMarkdownLinkContext.Provider value={true}>{children}</InsideMarkdownLinkContext.Provider>
			</a>
		);
	}

	return (
		<a
			onClick={(event) => {
				event.preventDefault();
			}}
		>
			<InsideMarkdownLinkContext.Provider value={true}>{children}</InsideMarkdownLinkContext.Provider>
		</a>
	);
}
