import { memo, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { FilePreview } from "@shared/protocol/types";

import { isMobileRemote } from "../../../app/bridge-mobile";
import { useT } from "../../../i18n";
import { formatFileSize } from "../../../shared/lib/file-size";
import { highlightCode } from "../../../shared/lib/highlight";
import { detectLineEnding, toLineFeeds, withLineEnding, type LineEnding } from "../../../shared/lib/line-ending";
import { lastPathSegment } from "../../../shared/lib/path";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { usePiStore } from "../../../app/store";
import {
	AudioPlayer,
	CheckIcon,
	CrossIcon,
	DownloadIcon,
	OpenExternalIcon,
	PencilIcon,
	UndoIcon,
} from "../../../shared/ui";

/** One text preview. Highlighting runs once per content, not per render. */
const TextView = memo(function TextView({ content, language }: { content: string; language?: string }) {
	const t = useT();
	const html = useMemo(() => (language ? highlightCode(content, language) : undefined), [content, language]);
	if (content === "") return <div className="viewer-message">{t("viewer.empty")}</div>;
	if (html === undefined) return <pre className="viewer-code">{content}</pre>;
	// `highlightCode` returns escaped HTML, so assigning it as HTML is safe.
	return <pre className="viewer-code hljs" dangerouslySetInnerHTML={{ __html: html }} />;
});

/**
 * The body of the file viewer, by preview kind.
 *
 * Presentational on purpose: tests render it directly, and the pane only
 * adds fetching and chrome around it.
 */
export function FilePreviewBody({ preview }: { preview: FilePreview }) {
	const t = useT();
	switch (preview.kind) {
		case "text":
			return (
				<>
					<TextView content={preview.content} language={preview.language} />
					{preview.truncated ? (
						<div className="viewer-note">{t("viewer.truncated", { size: formatFileSize(preview.size) })}</div>
					) : null}
				</>
			);
		case "image":
			return <img className="viewer-image" src={preview.dataUrl} alt={t("viewer.imageAlt")} />;
		case "audio":
			return <AudioPlayer className="viewer-audio" src={preview.dataUrl} ariaLabel={t("viewer.audioAlt")} />;
		case "binary":
			return <div className="viewer-message">{t("viewer.binary")}</div>;
		case "too-large":
			return <div className="viewer-message">{t("viewer.tooLarge", { size: formatFileSize(preview.size) })}</div>;
	}
}

/**
 * The textarea of the file viewer's edit mode.
 *
 * Presentational on purpose: tests render it directly. The pane owns Esc and
 * ⌘/Ctrl+S, which work wherever the focus is inside the editor.
 */
export function FileEditor({
	content,
	onChange,
	error,
}: {
	content: string;
	onChange: (next: string) => void;
	/** Why the last save did not land; the draft stays open so it can be retried. */
	error?: string;
}) {
	const t = useT();
	return (
		<>
			<textarea
				className="viewer-editor"
				aria-label={t("viewer.editLabel")}
				value={content}
				spellCheck={false}
				autoFocus
				onChange={(event) => onChange(event.target.value)}
			/>
			{error ? (
				<div className="viewer-note" data-error="true">
					{error}
				</div>
			) : null}
		</>
	);
}

/** The workspace file inline in the main area, where the transcript otherwise is. */
export function FilePane({ path, onClose }: { path: string; onClose: () => void }) {
	const t = useT();
	const mobile = isMobileRemote();
	const openLabel = t(mobile ? "viewer.download" : "viewer.open");
	const [preview, setPreview] = useState<FilePreview | null>(null);
	const [failed, setFailed] = useState(false);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	// The text the edit started from: comparing against it makes "dirty" mean the
	// user changed something, not merely that they typed and undid it.
	const [baseline, setBaseline] = useState("");
	const [lineEnding, setLineEnding] = useState<LineEnding>("\n");
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const cwd = usePiStore((state) => state.cwd);
	const refreshGit = usePiStore((state) => state.refreshGit);
	useEscapeToClose(onClose, { enabled: !editing, skipWhileTyping: true });

	useEffect(() => {
		let cancelled = false;
		window.pi.previewFile(cwd, path).then(
			(next) => {
				if (!cancelled) setPreview(next);
			},
			() => {
				if (!cancelled) setFailed(true);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [cwd, path]);

	const text = preview?.kind === "text" ? preview : null;
	// A cut-off preview is only the head of the file; editing it would save that
	// head back over the whole file, so the offer is withheld rather than unsafe.
	const editable = Boolean(text && !text.truncated);
	const dirty = editing && draft !== baseline;

	const startEditing = () => {
		if (!text) return;
		setLineEnding(detectLineEnding(text.content));
		setBaseline(toLineFeeds(text.content));
		setDraft(toLineFeeds(text.content));
		setSaveError(null);
		setEditing(true);
	};

	const cancelEditing = () => {
		setEditing(false);
		setSaveError(null);
	};

	const save = async () => {
		if (!text || saving) return;
		const content = withLineEnding(draft, lineEnding);
		if (content === text.content) {
			cancelEditing();
			return;
		}
		setSaving(true);
		try {
			setPreview(await window.pi.saveFile(cwd, path, content));
			setEditing(false);
			setSaveError(null);
			void refreshGit();
		} catch (error) {
			setSaveError(errorMessage(error));
		} finally {
			setSaving(false);
		}
	};

	const handlers = useRef({ save, cancel: cancelEditing });
	useEffect(() => {
		handlers.current = { save, cancel: cancelEditing };
	});
	useEffect(() => {
		if (!editing) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				handlers.current.cancel();
				return;
			}
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
				event.preventDefault();
				void handlers.current.save();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [editing]);

	return (
		<section className="viewer-pane">
			<div className="viewer-pane-header">
				<div className="viewer-title">
					<div className="viewer-name" data-dirty={dirty ? true : undefined}>
						{lastPathSegment(path)}
					</div>
					<div className="viewer-path" title={path}>
						{path}
					</div>
				</div>
				{preview ? (
					<span className="viewer-meta">{dirty ? t("viewer.unsaved") : formatFileSize(preview.size)}</span>
				) : null}
				<div className="head-actions">
					{editing ? (
						<>
							<button
								className="link-button icon-button"
								data-busy={saving}
								aria-busy={saving}
								disabled={saving || !dirty}
								aria-label={saving ? t("viewer.saving") : t("viewer.save")}
								title={saving ? t("viewer.saving") : t("viewer.save")}
								onClick={() => void save()}
							>
								<CheckIcon size={13} />
							</button>
							<button
								className="link-button icon-button"
								aria-label={t("viewer.cancel")}
								title={t("viewer.cancel")}
								onClick={cancelEditing}
							>
								<UndoIcon />
							</button>
						</>
					) : (
						<>
							{editable ? (
								<button
									className="link-button icon-button"
									aria-label={t("viewer.edit")}
									title={t("viewer.edit")}
									onClick={startEditing}
								>
									<PencilIcon size={13} />
								</button>
							) : null}
							<button
								className="link-button icon-button"
								aria-label={openLabel}
								title={openLabel}
								onClick={() => {
									void window.pi.openPath(path).catch((error: unknown) => {
										usePiStore.getState().pushNotice("error", errorMessage(error));
									});
								}}
							>
								{mobile ? <DownloadIcon /> : <OpenExternalIcon />}
							</button>
						</>
					)}
					<button
						className="link-button icon-button"
						aria-label={t("viewer.close")}
						title={t("viewer.close")}
						onClick={onClose}
					>
						<CrossIcon />
					</button>
				</div>
			</div>
			<div className="viewer-body" data-loading={preview ? undefined : true} data-editing={editing ? true : undefined}>
				{editing ? (
					<FileEditor
						content={draft}
						onChange={setDraft}
						error={saveError ? t("viewer.saveFailed", { reason: saveError }) : undefined}
					/>
				) : preview ? (
					<FilePreviewBody preview={preview} />
				) : (
					<div className="viewer-message">{failed ? t("viewer.loadFailed") : "…"}</div>
				)}
			</div>
		</section>
	);
}
