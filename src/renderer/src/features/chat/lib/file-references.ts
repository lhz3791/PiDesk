/**
 * File references in the composer.
 *
 * A drag shows a chip with the file's name, but the prompt pi receives must
 * name the file by its absolute path — that is what its own tools can open. The
 * chip is therefore a display of a path, not a token in the draft text: the
 * paths are prepended to the message on submit, so the draft stays exactly what
 * the user typed and a path with spaces or brackets cannot break the prompt.
 */
import { lastPathSegment } from "../../../shared/lib/path";

/** One file the draft will mention, addressed by its absolute path. */
export interface FileReference {
	/** Stable key for React and for removing a single chip. */
	id: string;
	/** Absolute path handed to pi on submit. */
	path: string;
	/** Last segment, shown on the chip. */
	name: string;
}

/** Files per message. A drop of a whole folder's selection is still a prompt. */
export const MAX_FILE_REFERENCES = 20;

let sequence = 0;

function nextReferenceId(): string {
	sequence += 1;
	return `file-${Date.now().toString(36)}-${sequence}`;
}

/** The chip label of a path: its last segment, on either separator. */
function fileNameOf(path: string): string {
	return lastPathSegment(path);
}

function fileReference(path: string): FileReference {
	return { id: nextReferenceId(), path, name: fileNameOf(path) };
}

/**
 * Adds paths to the draft's references, skipping the ones already attached.
 *
 * Dragging the same file twice is a slip, not an instruction to send it twice,
 * and a drop that mixes OS files with an in-app drag must not duplicate a path
 * seen through both. Nothing new returns the input unchanged, so a caller can
 * hand the result straight to `setState` without a pointless render.
 */
export function addFileReferences(
	current: readonly FileReference[],
	paths: readonly string[],
): readonly FileReference[] {
	const seen = new Set(current.map((reference) => reference.path));
	const added: FileReference[] = [];
	for (const path of paths) {
		if (!path || seen.has(path)) continue;
		seen.add(path);
		added.push(fileReference(path));
	}
	return added.length ? [...current, ...added] : current;
}

/**
 * The message pi receives: the paths, one per line, then the user's own words.
 *
 * An empty draft is still worth sending — "here are these files" is a complete
 * request — which is why the references come before the text and the text keeps
 * its blank lines exactly as typed.
 */
export function promptWithFileReferences(text: string, references: readonly FileReference[]): string {
	if (!references.length) return text;
	const paths = references.map((reference) => reference.path).join("\n");
	const body = text.trim();
	return body ? `${paths}\n\n${text}` : paths;
}
