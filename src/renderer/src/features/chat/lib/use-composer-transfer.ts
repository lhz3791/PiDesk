import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";

import { tauriCore } from "../../../app/bridge-tauri";
import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { draggedPaths, isFileDrag } from "../../../shared/lib/file-drag";
import { formatBytes, imageFilesFromDataTransfer, MAX_IMAGE_BYTES, MAX_IMAGES } from "./attachments";
import { pickAttachments } from "./attachment-picker";
import { nativeImageFile, imagePasteFallback } from "./image-paste";

export function useComposerTransfer(
	addFiles: (files: File[], paths: string[]) => Promise<void>,
	sessionKey: string | undefined,
	room: number,
) {
	const [dragging, setDragging] = useState(false);
	const pushNotice = usePiStore((state) => state.pushNotice);
	const t = useT();
	const [picking, setPicking] = useState(false);
	const generation = useRef(0);
	useEffect(
		() => () => {
			generation.current++;
		},
		[sessionKey],
	);

	const pickFiles = async (input: HTMLInputElement | null) => {
		const core = tauriCore();
		if (!core) return input?.click();
		if (picking) return;
		const ticket = ++generation.current;
		const current = () => ticket === generation.current && usePiStore.getState().activeSessionKey === sessionKey;
		setPicking(true);
		try {
			const selected = await pickAttachments(
				core,
				[
					t("composer.chooseAttachments"),
					t("composer.attach"),
					t("dialog.cancel"),
					t("composer.allFiles"),
					t("composer.imageFiles"),
				],
				room,
				current,
				(issue, name) => {
					if (issue === "overflow") pushNotice("warning", t("composer.imageLimit", { count: MAX_IMAGES }));
					else if (issue === "image-limit")
						pushNotice(
							"warning",
							t("composer.imageTooLarge", { name: name ?? "", size: formatBytes(MAX_IMAGE_BYTES) }),
						);
					else pushNotice("error", t(issue === "picker" ? "composer.pickerFailed" : "composer.imageReadFailed"));
				},
			);
			if (selected && current()) await addFiles(selected.images, selected.paths);
		} catch {
			if (current()) pushNotice("error", t("composer.pickerFailed"));
		} finally {
			setPicking(false);
		}
	};

	const fallback = useMemo(() => {
		const core = tauriCore();
		if (!core) return;
		return imagePasteFallback(
			async () => nativeImageFile(await core.invoke("paste_image", {})),
			(file) => addFiles([file], []),
			(error) => {
				if (error === "image-limit" || (error instanceof Error && error.message === "image-limit")) {
					pushNotice("warning", t("composer.imageTooLarge", { name: "image", size: formatBytes(MAX_IMAGE_BYTES) }));
				} else pushNotice("error", t("composer.imageReadFailed"));
			},
		);
	}, [addFiles, pushNotice, t]);
	useEffect(() => fallback?.cancel, [fallback, sessionKey]);

	const onPasteShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (!fallback || !event.isTrusted || event.altKey || event.repeat || event.nativeEvent.isComposing) return;
		if (
			((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") ||
			(event.shiftKey && event.key === "Insert")
		) {
			fallback.shortcut();
		}
	};
	const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const transfer = event.clipboardData;
		// WebKitGTK can deliver a 0-byte File stub when clipboard file access is blocked;
		// ignore empty stubs so the native clipboard fallback still reads the image bytes.
		const files = imageFilesFromDataTransfer(transfer).filter((file) => file.size > 0);
		const text = transfer?.getData("text/plain");
		fallback?.cancel();
		if (files.length) {
			if (!text) event.preventDefault();
			addFiles(files, []);
		} else if (!text && event.isTrusted) {
			fallback?.emptyPaste();
		}
	};

	// Handle file drops on the whole window to prevent navigation to file://.
	useEffect(() => {
		const hasFiles = (event: DragEvent) => isFileDrag(event.dataTransfer?.types);
		const onDragOver = (event: DragEvent) => {
			if (!hasFiles(event)) return;
			event.preventDefault();
			setDragging(true);
		};
		const onDragLeave = (event: DragEvent) => {
			if (event.relatedTarget === null) setDragging(false);
		};
		const onDrop = (event: DragEvent) => {
			if (!hasFiles(event)) return;
			event.preventDefault();
			setDragging(false);
			addFiles(imageFilesFromDataTransfer(event.dataTransfer), draggedPaths(event.dataTransfer));
		};
		window.addEventListener("dragover", onDragOver);
		window.addEventListener("dragleave", onDragLeave);
		window.addEventListener("drop", onDrop);
		return () => {
			window.removeEventListener("dragover", onDragOver);
			window.removeEventListener("dragleave", onDragLeave);
			window.removeEventListener("drop", onDrop);
		};
	}, [addFiles]);
	return { dragging, onPaste, onPasteShortcut, cancelPaste: fallback?.cancel, picking, pickFiles };
}
