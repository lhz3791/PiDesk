import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { FilePreview } from "@shared/protocol/types";

import { isMobileRemote } from "../../../app/bridge-mobile";
import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { createUnifiedDiff } from "../../../shared/lib/diff";
import { formatFileSize } from "../../../shared/lib/file-size";
import { highlightCode } from "../../../shared/lib/highlight";
import { detectLineEnding, toLineFeeds, withLineEnding, type LineEnding } from "../../../shared/lib/line-ending";
import { lastPathSegment } from "../../../shared/lib/path";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import {
	AudioPlayer,
	CheckIcon,
	CrossIcon,
	DownloadIcon,
	OpenExternalIcon,
	PencilIcon,
	UndoIcon,
} from "../../../shared/ui";
import { isWorkspaceAgentActive, reconcileDiskUpdate, type ExternalFileChange } from "../lib/file-sync";
import { DiffView } from "./DiffView";
import { FileConflictBanner } from "./FileConflictBanner";

/** One text preview. Highlighting runs once per content, not per render. */
const TextView = memo(function TextView({ content, language }: { content: string; language?: string }) {
	const t = useT();
	const html = useMemo(() => (language ? highlightCode(content, language) : undefined), [content, language]);
	if (content === "") return <div className="viewer-message">{t("viewer.empty")}</div>;
	if (html === undefined) return <pre className="viewer-code">{content}</pre>;
	// `highlightCode` returns escaped HTML, so assigning it as HTML is safe.
	return <pre className="viewer-code hljs" dangerouslySetInnerHTML={{ __html: html }} />;
});

/** The body of the file viewer, by preview kind. */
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

/** The textarea of the file viewer's edit mode. */
export function FileEditor({
	content,
	onChange,
	error,
	readOnly = false,
}: {
	content: string;
	onChange: (next: string) => void;
	error?: string;
	/** Locks input while a save IPC is in flight so keystrokes are never dropped. */
	readOnly?: boolean;
}) {
	const t = useT();
	return (
		<>
			<textarea
				className="viewer-editor"
				aria-label={t("viewer.editLabel")}
				value={content}
				readOnly={readOnly}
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

/** The workspace file inline in the main area, with optimistic concurrency protection. */
export function FilePane({ path, onClose }: { path: string; onClose: () => void }) {
	const t = useT();
	const mobile = isMobileRemote();
	const openLabel = t(mobile ? "viewer.download" : "viewer.open");
	const [preview, setPreview] = useState<FilePreview | null>(null);
	const [failed, setFailed] = useState(false);
	const [deletedOnDisk, setDeletedOnDisk] = useState(false);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [baseline, setBaseline] = useState("");
	const [lineEnding, setLineEnding] = useState<LineEnding>("\n");
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [externalChange, setExternalChange] = useState<ExternalFileChange | null>(null);
	const [comparing, setComparing] = useState(false);

	const cwd = usePiStore((state) => state.cwd);
	const gitEpoch = usePiStore((state) => state.gitEpoch);
	const gitStatus = usePiStore((state) => state.gitStatus);
	const agentActive = usePiStore(isWorkspaceAgentActive);
	const notifyFileSaved = usePiStore((state) => state.notifyFileSaved);
	useEscapeToClose(onClose, { enabled: !editing, skipWhileTyping: true });

	const text = preview?.kind === "text" ? preview : null;
	const editable = Boolean(text && !text.truncated && !deletedOnDisk);
	const dirty = editing && draft !== baseline;

	const opSeqRef = useRef(0);
	const loadedRef = useRef(false);
	const lastFocusCheckRef = useRef(0);
	const stateRef = useRef({
		editing,
		dirty,
		preview,
		saving,
		externalChange,
	});
	useEffect(() => {
		stateRef.current = { editing, dirty, preview, saving, externalChange };
	});

	const applyDiskTextToEditor = useCallback((next: Extract<FilePreview, { kind: "text" }>) => {
		setPreview(next);
		setLineEnding(detectLineEnding(next.content));
		const lf = toLineFeeds(next.content);
		setBaseline(lf);
		setDraft(lf);
		setExternalChange(null);
		setComparing(false);
		setDeletedOnDisk(false);
		setSaveError(null);
	}, []);

	const checkDisk = useCallback(
		(initial = false) => {
			if (!initial && stateRef.current.saving) return;
			const seq = ++opSeqRef.current;
			window.pi.previewFile(cwd, path).then(
				(next) => {
					if (seq !== opSeqRef.current) return;
					if (!loadedRef.current) {
						loadedRef.current = true;
						setPreview(next);
						setFailed(false);
						setDeletedOnDisk(false);
						return;
					}
					const current = stateRef.current;
					const result = reconcileDiskUpdate({
						editing: current.editing,
						dirty: current.dirty,
						currentPreview: current.preview,
						diskPreview: next,
						hasConflict: current.externalChange !== null,
					});
					switch (result.action) {
						case "noop":
							return;
						case "updatePreview":
							setPreview(result.preview);
							setDeletedOnDisk(false);
							return;
						case "syncCleanEditor":
							if (result.preview.kind === "text") applyDiskTextToEditor(result.preview);
							return;
						case "exitCleanEditor":
							setPreview(result.preview);
							setEditing(false);
							setExternalChange(null);
							setComparing(false);
							setDeletedOnDisk(false);
							return;
						case "markConflict":
							setExternalChange(result.change);
							setDeletedOnDisk(false);
							return;
						case "clearConflict":
							setExternalChange(null);
							setComparing(false);
							return;
					}
				},
				() => {
					if (seq !== opSeqRef.current) return;
					if (!loadedRef.current) {
						setFailed(true);
						return;
					}
					if (stateRef.current.editing && stateRef.current.dirty) {
						setExternalChange({ kind: "deleted" });
					} else {
						setDeletedOnDisk(true);
						setEditing(false);
						setExternalChange(null);
						setComparing(false);
					}
				},
			);
		},
		[cwd, path, applyDiskTextToEditor],
	);

	// Initial load and refresh when workspace settles or git status updates.
	useEffect(() => {
		loadedRef.current = false;
		checkDisk(true);
		return () => {
			opSeqRef.current += 1;
		};
	}, [cwd, path, checkDisk]);

	useEffect(() => {
		if (!loadedRef.current) return;
		checkDisk(false);
	}, [gitEpoch, gitStatus, checkDisk]);

	// Check disk on window focus/visibility even when no kernel is running.
	useEffect(() => {
		const onFocus = () => {
			if (document.visibilityState === "hidden") return;
			const now = Date.now();
			if (now - lastFocusCheckRef.current < 1000) return;
			lastFocusCheckRef.current = now;
			checkDisk(false);
		};
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onFocus);
		return () => {
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onFocus);
		};
	}, [checkDisk]);

	// Poll gently only while an agent is actively running in this workspace.
	useEffect(() => {
		if (!agentActive) return;
		const timer = window.setInterval(() => checkDisk(false), 2000);
		return () => window.clearInterval(timer);
	}, [agentActive, checkDisk]);

	const startEditing = () => {
		if (!text || deletedOnDisk) return;
		setLineEnding(detectLineEnding(text.content));
		setBaseline(toLineFeeds(text.content));
		setDraft(toLineFeeds(text.content));
		setSaveError(null);
		setExternalChange(null);
		setComparing(false);
		setEditing(true);
	};

	const cancelEditing = () => {
		setEditing(false);
		setSaveError(null);
		setExternalChange(null);
		setComparing(false);
		if (loadedRef.current) checkDisk(false);
	};

	const reloadDisk = () => {
		if (externalChange?.kind !== "modified") return;
		if (externalChange.current.kind === "text" && !externalChange.current.truncated) {
			applyDiskTextToEditor(externalChange.current);
		} else {
			setPreview(externalChange.current);
			setEditing(false);
			setExternalChange(null);
			setComparing(false);
		}
	};

	const save = async (force = false) => {
		if (!text || saving) return;
		const content = withLineEnding(draft, lineEnding);
		if (!force && !externalChange && content === text.content) {
			cancelEditing();
			return;
		}
		const seq = ++opSeqRef.current;
		setSaving(true);
		setSaveError(null);
		try {
			const result = await window.pi.saveFile(cwd, path, content, {
				expectedRev: text.rev,
				force,
				createIfMissing: force && externalChange?.kind === "deleted",
			});
			if (seq !== opSeqRef.current) return;
			if (result.kind === "conflict") {
				setExternalChange({ kind: "modified", current: result.current });
				return;
			}
			if (result.kind === "deleted") {
				setExternalChange({ kind: "deleted" });
				return;
			}
			setPreview(result);
			setEditing(false);
			setExternalChange(null);
			setComparing(false);
			setDeletedOnDisk(false);
			setSaveError(null);
			notifyFileSaved();
		} catch (error) {
			if (seq === opSeqRef.current) setSaveError(errorMessage(error));
		} finally {
			if (seq === opSeqRef.current) setSaving(false);
		}
	};

	const handlers = useRef({ save: () => save(false), cancel: cancelEditing });
	useEffect(() => {
		handlers.current = { save: () => save(false), cancel: cancelEditing };
	});
	useEffect(() => {
		if (!editing) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				if (comparing) setComparing(false);
				else handlers.current.cancel();
				return;
			}
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
				event.preventDefault();
				void handlers.current.save();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [editing, comparing]);

	const diskConflictText =
		comparing && externalChange?.kind === "modified" && externalChange.current.kind === "text"
			? externalChange.current.content
			: null;
	const conflictDiff = useMemo(() => {
		if (diskConflictText === null) return null;
		return createUnifiedDiff(diskConflictText, withLineEnding(draft, lineEnding), lastPathSegment(path));
	}, [diskConflictText, draft, lineEnding, path]);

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
								onClick={() => void save(false)}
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
			<FileConflictBanner
				externalChange={externalChange}
				editing={editing}
				agentActive={agentActive}
				comparing={comparing}
				saving={saving}
				onToggleCompare={() => setComparing((value) => !value)}
				onReloadDisk={reloadDisk}
				onForceSave={() => void save(true)}
			/>
			<div className="viewer-body" data-loading={preview ? undefined : true} data-editing={editing ? true : undefined}>
				{editing ? (
					conflictDiff !== null ? (
						<div className="viewer-conflict-diff">
							<DiffView diff={{ path, diff: conflictDiff, truncated: false }} />
						</div>
					) : (
						<FileEditor
							content={draft}
							readOnly={saving}
							onChange={setDraft}
							error={saveError ? t("viewer.saveFailed", { reason: saveError }) : undefined}
						/>
					)
				) : deletedOnDisk ? (
					<div className="viewer-message">{t("viewer.deletedOnDisk")}</div>
				) : preview ? (
					<FilePreviewBody preview={preview} />
				) : (
					<div className="viewer-message">{failed ? t("viewer.loadFailed") : "…"}</div>
				)}
			</div>
		</section>
	);
}
