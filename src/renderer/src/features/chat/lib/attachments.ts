/**
 * Image attachments for the composer.
 *
 * The pi RPC protocol takes images as `{ type: "image", data, mimeType }` with
 * base64 data, so everything here is about turning browser `File` objects into
 * that shape while keeping the checks (type, size, count) in one place.
 */
import type { ImageContent } from "@shared/protocol/types";

export interface ImageAttachment extends ImageContent {
	/** Stable key for React and for removing a single thumbnail. */
	id: string;
	/** Original file name, shown on hover. */
	name: string;
	/** Byte size, only used for the "too large" message. */
	size: number;
}

/** Formats pi's providers accept; anything else would fail deep inside the agent. */
export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES = 8;

let sequence = 0;

function nextAttachmentId(): string {
	sequence += 1;
	return `image-${Date.now().toString(36)}-${sequence}`;
}

export function isSupportedImageType(mimeType: string): boolean {
	return (IMAGE_MIME_TYPES as readonly string[]).includes(mimeType);
}

/** Rounded, human-readable size for notices: "1.4 MB". */
export function formatBytes(bytes: number): string {
	if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Splits a `data:` URL into its mime type and base64 payload.
 *
 * Pasting a screenshot gives a `File` whose `type` is already set, but a drag
 * from some apps does not, so the data URL is the more reliable source.
 */
export function decodeDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
	const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
	if (!match) return null;
	return { mimeType: match[1]!, data: match[2]! };
}

/** Builds an attachment from an already-read data URL. */
export function attachmentFromDataUrl(
	dataUrl: string,
	meta: { name?: string; size?: number } = {},
): ImageAttachment | null {
	const decoded = decodeDataUrl(dataUrl);
	if (!decoded || !isSupportedImageType(decoded.mimeType)) return null;
	return {
		type: "image",
		id: nextAttachmentId(),
		name: meta.name || "image",
		size: meta.size ?? Math.round((decoded.data.length * 3) / 4),
		mimeType: decoded.mimeType,
		data: decoded.data,
	};
}

/**
 * Builds an attachment from an image that came back from elsewhere.
 *
 * A taken-back prompt carries the images the user sent (pi stores them as
 * `{ type, data, mimeType }`), and the composer shows them again as attachments:
 * without a name and size the thumbnail row would show blank tooltips.
 */
export function attachmentFromContent(image: ImageContent): ImageAttachment {
	return {
		type: "image",
		id: nextAttachmentId(),
		name: "image",
		size: Math.round((image.data.length * 3) / 4),
		mimeType: image.mimeType,
		data: image.data,
	};
}

/** Reads a picked/dropped/pasted file into an attachment. */
export async function readFileAsAttachment(file: File): Promise<ImageAttachment | null> {
	const dataUrl = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error ?? new Error("Could not read the image"));
		reader.onload = () => resolve(String(reader.result));
		reader.readAsDataURL(file);
	});
	return attachmentFromDataUrl(dataUrl, { name: file.name, size: file.size });
}

/**
 * Files from a drop or paste event.
 *
 * Clipboard items expose images as `kind === "file"`; dropping uses `files`.
 * Both are collected so mixed sources behave the same.
 */
export function imageFilesFromDataTransfer(transfer: DataTransfer | null): File[] {
	if (!transfer) return [];
	// Both sources can describe the same payload, and `getAsFile()` returns a new
	// File object each call, so identity is not enough to dedupe: match on the
	// metadata instead. Without this, a pasted screenshot is added twice.
	const files = new Map<string, File>();
	const add = (file: File | null) => {
		if (!file) return;
		const key = `${file.name}|${file.size}|${file.type}|${file.lastModified}`;
		if (!files.has(key)) files.set(key, file);
	};
	for (const item of Array.from(transfer.items ?? [])) {
		if (item.kind === "file") add(item.getAsFile());
	}
	for (const file of Array.from(transfer.files ?? [])) add(file);
	return [...files.values()];
}

/** Strips UI-only fields before the images go over IPC. */
export function toImageContent(attachments: ImageAttachment[]): ImageContent[] {
	return attachments.map(({ type, data, mimeType }) => ({ type, data, mimeType }));
}
