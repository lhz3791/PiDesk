/**
 * File references dragged into the composer.
 *
 * A drag carries a path, never a file's content: pi reads files with its own
 * tools, so the composer only has to hand the agent something it can open. The
 * files and git panels start such a drag with their own mime type, which is how
 * a drop can be told apart from an OS drop — the same gesture, two sources.
 * An OS drop arrives as a `File` instead; the desktop bridge resolves its path.
 */
import type { DragEvent } from "react";

/** Private mime type of an in-app file drag; the payload is the absolute path. */
export const FILE_DRAG_MIME = "application/x-pidesk-file";

/** True for a drag that carries files, from the OS or from this app's panels. */
export function isFileDrag(types: readonly string[] | null | undefined): boolean {
	if (!types) return false;
	return types.includes("Files") || types.includes(FILE_DRAG_MIME);
}

/** Starts a drag of one file, addressed by its absolute path. */
export function startFileDrag(event: DragEvent<HTMLElement>, path: string): void {
	if (!path) return;
	event.dataTransfer.effectAllowed = "copy";
	event.dataTransfer.setData(FILE_DRAG_MIME, path);
	// Dropping into another app should paste something meaningful, so the path
	// travels as plain text too; this app reads only the mime above.
	event.dataTransfer.setData("text/plain", path);
}

/**
 * Absolute paths of an in-app file drag.
 *
 * Only a drop can read the payload: while a drag hovers, the browser keeps
 * `getData` empty for everything but the types.
 */
export function draggedPaths(transfer: DataTransfer | null): string[] {
	const raw = transfer?.getData(FILE_DRAG_MIME) ?? "";
	return raw
		.split("\n")
		.map((path) => path.trim())
		.filter(Boolean);
}
