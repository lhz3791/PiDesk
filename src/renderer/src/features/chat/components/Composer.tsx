import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { ImageContent } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { ArrowUpIcon, CrossIcon, Icon, PencilIcon } from "../../../shared/ui";
import { useComposerTransfer } from "../lib/use-composer-transfer";
import {
	MAX_IMAGES,
	MAX_IMAGE_BYTES,
	formatBytes,
	isSupportedImageType,
	attachmentFromContent,
	readFileAsAttachment,
	toImageContent,
	type ImageAttachment,
} from "../lib/attachments";
import {
	addFileReferences,
	MAX_FILE_REFERENCES,
	promptWithFileReferences,
	type FileReference,
} from "../lib/file-references";
import { DraftChips } from "./DraftChips";
import { usePiStore } from "../../../app/store";
import { SessionConfigControl } from "../../models";
import { StatusMetrics } from "../../status";
import { ProjectStrip } from "../../workspace";

/**
 * What an extension (or a prompt taken back for editing) puts into the composer.
 *
 * A plain string is the usual `set_editor_text`; the object form is this app's
 * own, carrying the attachments of a prompt that came back — a taken-back run or
 * a message pulled out of pi's queue. `images: []` means "this prompt had none"
 * and replaces the draft's attachments, which is why the field is spread into
 * the detail explicitly rather than left out.
 */
type EditorTextDetail = string | { text: string; images?: ImageContent[] };

function PaperclipIcon() {
	return (
		<Icon size={17}>
			<path d="m20.5 10-9.2 9.2a5.65 5.65 0 0 1-8-8l8.1-8.1a3.7 3.7 0 1 1 5.2 5.2l-8.1 8.1a1.75 1.75 0 0 1-2.5-2.5L13.5 6.4" />
		</Icon>
	);
}

function StopIcon() {
	return (
		<>
			<svg className="stop-ring" viewBox="0 0 28 28" aria-hidden="true">
				<circle cx="14" cy="14" r="12.75" fill="none" stroke="currentColor" strokeWidth="1.8" opacity="0.24" />
				<path
					d="M14 1.25A12.75 12.75 0 0 1 25.04 20.375"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.8"
					strokeLinecap="round"
				/>
			</svg>
			<Icon size={16}>
				<rect x="5" y="5" width="14" height="14" rx="3.5" fill="currentColor" stroke="none" />
			</Icon>
		</>
	);
}

/**
 * One message waiting in pi's queue, with the two things the user can still do.
 *
 * The text takes the shrinking role and the buttons keep their size: a long
 * prompt used to push the actions out of the chip's clipped box, which made a
 * queued message look like it could no longer be touched. Editing returns the
 * prompt (and its images) to the composer, deleting drops just this one.
 */
const QueuedBadge = memo(function QueuedBadge({
	kind,
	label,
	message,
	index,
	onEdit,
	onRemove,
}: {
	kind: "steering" | "followUp";
	label: string;
	message: string;
	index: number;
	onEdit: (kind: "steering" | "followUp", index: number) => Promise<void>;
	onRemove: (kind: "steering" | "followUp", index: number) => Promise<boolean>;
}) {
	const t = useT();
	return (
		<span className="queue-badge" title={`${label} ${message}`}>
			<span className="queue-badge-text">
				<span className="queue-badge-kind">{label}</span> {message}
			</span>
			{/* The pair sits in one tight group at the chip's right edge: two separate
			    flex children spaced by the chip's own gap read as two unrelated
			    controls, and made the chip look wider than its text needs. */}
			<span className="queue-badge-actions">
				<button
					type="button"
					className="queue-action"
					onClick={() => void onEdit(kind, index)}
					title={t("composer.editQueued")}
					aria-label={t("composer.editQueued")}
				>
					<PencilIcon size={12} />
				</button>
				<button
					type="button"
					className="queue-action queue-remove"
					onClick={() => void onRemove(kind, index)}
					title={t("composer.removeQueued")}
					aria-label={t("composer.removeQueued")}
				>
					<CrossIcon />
				</button>
			</span>
		</span>
	);
});

export function Composer() {
	const t = useT();
	const [text, setText] = useState("");
	const [images, setImages] = useState<ImageAttachment[]>([]);
	// Files the draft names by path. A drop is greyed into chips here and only
	// becomes part of the message on submit, so the draft stays what was typed.
	const [files, setFiles] = useState<FileReference[]>([]);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	const streaming = usePiStore((state) => Boolean(state.session?.isStreaming));
	const compacting = usePiStore((state) => Boolean(state.session?.isCompacting));
	const status = usePiStore((state) => state.status);
	// An open blocks its send, not its draft: the conversation can be replaced
	// under the composer (the previous one stays until the answer lands) and a
	// session that is still loading takes no input, so `opening` is the window the
	// send has to wait out. The text itself stays editable throughout.
	const opening = usePiStore((state) => state.opening);
	const queue = usePiStore((state) => state.queue);
	const sendPrompt = usePiStore((state) => state.sendPrompt);
	const removeQueuedMessage = usePiStore((state) => state.removeQueuedMessage);
	const editQueuedMessage = usePiStore((state) => state.editQueuedMessage);
	const abort = usePiStore((state) => state.abort);
	const pushNotice = usePiStore((state) => state.pushNotice);
	const activeSessionKey = usePiStore((state) => state.activeSessionKey);
	const autoContinue = usePiStore((state) => state.autoContinue);

	const stopLabel = t(compacting ? "composer.stopCompaction" : "composer.stop");
	// Only the session on screen can show its wait; a buffered background wait is
	// restored with that session's snapshot when it is opened again.
	const pendingAutoContinue = autoContinue?.sessionKey === activeSessionKey ? autoContinue : null;
	const sendBlocked = status !== "ready" || opening !== null;

	const autosize = useCallback(() => {
		const element = textareaRef.current;
		if (!element) return;
		element.style.height = "auto";
		element.style.height = `${Math.min(element.scrollHeight, 260)}px`;
	}, []);

	useEffect(() => {
		const handler = (event: Event) => {
			const detail = (event as CustomEvent<EditorTextDetail>).detail;
			const text =
				typeof detail === "string" ? detail : detail && typeof detail.text === "string" ? detail.text : undefined;
			if (text === undefined) return;
			setText(text);
			// A taken-back or re-edited prompt comes with the attachments it was sent
			// with, so re-sending it looks exactly like the send it replaces instead of
			// silently dropping them. An array — even an empty one — is the sender saying
			// "these are the images", so the composer's own draft is replaced rather than
			// mixed with them.
			if (typeof detail !== "string" && Array.isArray(detail?.images)) {
				setImages(detail.images.map((image) => attachmentFromContent(image)));
			}
			// The text did not come from a keystroke: grow the box and put the cursor
			// in it, because the reason the text is here is that it is about to be edited.
			requestAnimationFrame(() => {
				autosize();
				const element = textareaRef.current;
				if (!element) return;
				element.focus();
				element.setSelectionRange(text.length, text.length);
			});
		};
		window.addEventListener("pi:set-editor-text", handler);
		return () => window.removeEventListener("pi:set-editor-text", handler);
	}, [autosize]);

	/**
	 * Validates and reads picked/dropped/pasted files.
	 *
	 * A drop can contain anything, so unsupported or oversized files are reported
	 * one by one instead of silently swallowing the drop.
	 */
	const addFiles = useCallback(
		async (files: File[]) => {
			if (!files.length) return;
			const room = MAX_IMAGES - images.length;
			if (room <= 0) {
				pushNotice("warning", t("composer.imageLimit", { count: MAX_IMAGES }));
				return;
			}
			if (files.length > room) pushNotice("warning", t("composer.imageLimit", { count: MAX_IMAGES }));

			const accepted: ImageAttachment[] = [];
			for (const file of files.slice(0, room)) {
				const name = file.name || "image";
				// `type` is empty for some drag sources; the data URL is checked after reading.
				if (file.type && !isSupportedImageType(file.type)) {
					pushNotice("warning", t("composer.imageUnsupported", { name }));
					continue;
				}
				if (file.size > MAX_IMAGE_BYTES) {
					pushNotice("warning", t("composer.imageTooLarge", { name, size: formatBytes(MAX_IMAGE_BYTES) }));
					continue;
				}
				try {
					const attachment = await readFileAsAttachment(file);
					if (attachment) accepted.push(attachment);
					else pushNotice("warning", t("composer.imageUnsupported", { name }));
				} catch (error) {
					pushNotice("error", t("composer.imageReadFailed"), errorMessage(error));
				}
			}
			// Last line of defence against duplicate sources (clipboard exposes the
			// same image through both `items` and `files`): one copy per payload.
			const unique = accepted.filter(
				(image, index) =>
					accepted.findIndex((other) => other.mimeType === image.mimeType && other.data === image.data) === index,
			);
			if (unique.length && usePiStore.getState().activeSessionKey === activeSessionKey)
				setImages((previous) => [...previous, ...unique].slice(0, MAX_IMAGES));
		},
		[activeSessionKey, images.length, pushNotice, t],
	);

	// Reject overflow as a whole: silently keeping only some paths would look like success.
	const addReferences = useCallback(
		(paths: string[]) => {
			const fresh = paths.filter((path) => path && !files.some((reference) => reference.path === path));
			if (!fresh.length) return;
			if (files.length + fresh.length > MAX_FILE_REFERENCES) {
				pushNotice("warning", t("composer.fileLimit", { count: MAX_FILE_REFERENCES }));
				return;
			}
			setFiles((previous) => [...addFileReferences(previous, fresh)]);
		},
		[files, pushNotice, t],
	);

	// Only images carry bytes. The native picker and in-app drags already know
	// ordinary paths; the bridge can also resolve an OS File when the host allows it.
	const addDroppedFiles = useCallback(
		async (dropped: File[], knownPaths: string[]) => {
			const paths = [...knownPaths];
			const attachments: File[] = [];
			for (const file of dropped) {
				if (!file.type || isSupportedImageType(file.type)) {
					attachments.push(file);
					continue;
				}
				// Non-image File objects carry no filesystem path in the WebView.
				pushNotice("warning", t("composer.fileUnsupported", { name: file.name || "file" }));
			}
			if (paths.length) addReferences(paths);
			if (attachments.length) await addFiles(attachments);
		},
		[addFiles, addReferences, pushNotice, t],
	);

	const { dragging, onPaste, onPasteShortcut, cancelPaste, pickFiles, picking } = useComposerTransfer(
		addDroppedFiles,
		activeSessionKey,
		MAX_IMAGES - images.length,
	);
	const busy = streaming || compacting;
	const hasDraft = text.trim().length > 0 || images.length > 0 || files.length > 0;
	const canSend = !sendBlocked && !compacting && !picking && hasDraft;
	// While a run streams with an empty draft (or during compaction), the stop
	// button takes the primary right-edge slot; typing while streaming reveals
	// send beside it so the draft can steer the running turn.
	const showSend = !busy || (streaming && !compacting && hasDraft);

	const removeImage = useCallback((id: string) => setImages((prev) => prev.filter((i) => i.id !== id)), []);
	const removeFile = useCallback((id: string) => setFiles((prev) => prev.filter((r) => r.id !== id)), []);
	const draftLabels = useMemo(() => ({ image: t("composer.removeImage"), file: t("composer.removeFile") }), [t]);

	/**
	 * Submits the draft. Sending starts a turn when idle and steers the active
	 * turn directly when a run is streaming.
	 */
	const submit = async () => {
		if (!canSend) return;
		cancelPaste?.();
		const value = text;
		const submittedImages = images;
		const submittedFiles = files;
		const attachments = toImageContent(images);
		// The whole path of every chip goes into the message: pi's own tools take
		// absolute paths, and the draft text stays exactly what the user typed.
		const message = promptWithFileReferences(value, files);
		setText("");
		setImages([]);
		setFiles([]);
		requestAnimationFrame(autosize);
		const accepted = await sendPrompt(message, attachments.length ? attachments : undefined);
		if (accepted) return;
		// The draft was cleared optimistically so the composer feels immediate; if pi
		// rejected the send, put it back rather than making the user retype it. A new
		// draft typed while the request was in flight wins over the restore.
		setText((current) => current || value);
		setImages((current) => (current.length > 0 ? current : submittedImages));
		setFiles((current) => (current.length > 0 ? current : submittedFiles));
		requestAnimationFrame(autosize);
	};

	const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
		onPasteShortcut(event);
		if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
			event.preventDefault();
			void submit();
			return;
		}
		if (event.key === "Escape" && (streaming || compacting || pendingAutoContinue)) {
			event.preventDefault();
			void abort();
		}
	};

	return (
		<div className="composer">
			<div className="composer-inner">
				{pendingAutoContinue ? (
					<div className="auto-continue-strip" role="status">
						<span>
							{t("composer.autoContinue", {
								attempt: pendingAutoContinue.attempt,
								max: pendingAutoContinue.maxAttempts,
								seconds: Math.max(1, Math.round(pendingAutoContinue.delayMs / 1000)),
							})}
						</span>
						<button type="button" className="text-button" onClick={() => void abort()}>
							{t("composer.autoContinueStop")}
						</button>
					</div>
				) : null}
				{queue.steering.length || queue.followUp.length ? (
					<div className="queue-badges">
						{queue.steering.map((message, index) => (
							<QueuedBadge
								key={`steer-${index}`}
								kind="steering"
								label={t("composer.queueSteer")}
								message={message}
								index={index}
								onEdit={editQueuedMessage}
								onRemove={removeQueuedMessage}
							/>
						))}
						{queue.followUp.map((message, index) => (
							<QueuedBadge
								key={`follow-${index}`}
								kind="followUp"
								label={t("composer.queueNext")}
								message={message}
								index={index}
								onEdit={editQueuedMessage}
								onRemove={removeQueuedMessage}
							/>
						))}
					</div>
				) : null}
				<div className="composer-card">
					<div className="composer-strip">
						<ProjectStrip />
						<StatusMetrics />
					</div>
					<div className="composer-box" data-dragging={dragging ? "true" : undefined}>
						{dragging ? <div className="composer-drop-hint">{t("composer.dropHint")}</div> : null}
						<input
							ref={fileInputRef}
							type="file"
							multiple
							hidden
							onChange={(event) => {
								void addDroppedFiles(Array.from(event.target.files ?? []), []);
								// Reset so picking the same file twice still fires a change.
								event.target.value = "";
							}}
						/>
						{images.length > 0 || files.length > 0 ? (
							<DraftChips
								images={images}
								files={files}
								labels={draftLabels}
								onRemoveImage={removeImage}
								onRemoveFile={removeFile}
							/>
						) : null}
						<textarea
							ref={textareaRef}
							value={text}
							placeholder={
								compacting ? t("composer.compacting") : streaming ? t("composer.streaming") : t("composer.idle")
							}
							onChange={(event) => {
								setText(event.target.value);
								autosize();
							}}
							onPaste={onPaste}
							onBlur={cancelPaste}
							onKeyDown={onKeyDown}
						/>
						<div className="composer-row" data-busy={busy}>
							<button
								type="button"
								className="attach-button"
								disabled={picking}
								onClick={() => void pickFiles(fileInputRef.current)}
								title={t("composer.attachFile")}
								aria-label={t("composer.attachFile")}
							>
								<PaperclipIcon />
							</button>
							<div className="composer-submit">
								<SessionConfigControl kind="model" />
								<SessionConfigControl kind="thinking" />
								{busy ? (
									<button
										type="button"
										className="stop-button"
										onClick={() => void abort()}
										title={stopLabel}
										aria-label={stopLabel}
									>
										<StopIcon />
									</button>
								) : null}
								{showSend ? (
									<button
										type="button"
										className="send-button"
										disabled={!canSend}
										onClick={() => void submit()}
										title={t("composer.send")}
										aria-label={t("composer.send")}
									>
										<ArrowUpIcon size={15} />
									</button>
								) : null}
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
