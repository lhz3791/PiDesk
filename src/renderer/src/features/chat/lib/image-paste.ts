import { MAX_IMAGE_BYTES } from "./attachments";

/** Native replies contain bytes, not a trustworthy MIME type. Verify the
 * signature for both clipboard and picked images before creating a File. */
export function nativeImageFile(payload: unknown, name?: string): File | null {
	if (!(payload instanceof ArrayBuffer)) throw new Error("Invalid image response");
	if (!payload.byteLength) return null;
	if (payload.byteLength > MAX_IMAGE_BYTES) throw new Error("image-limit");
	const bytes = new Uint8Array(payload);
	const prefix = String.fromCharCode(...bytes.subarray(0, 12));
	let format: string;
	if (prefix.startsWith("\x89PNG\r\n\x1a\n")) format = "png";
	else if (prefix.startsWith("\xff\xd8\xff")) format = "jpeg";
	else if (prefix.startsWith("GIF87a") || prefix.startsWith("GIF89a")) format = "gif";
	else if (prefix.startsWith("RIFF") && prefix.slice(8) === "WEBP") format = "webp";
	else throw new Error("Invalid image");
	return new File([payload], name || `image.${format}`, { type: `image/${format}` });
}

/** A WebKit textarea may receive an empty paste event or no event at all.
 * Give the normal paste event first refusal and invalidate a late GTK reply
 * when the draft changes, a new paste starts, or the composer unmounts. */
export function imagePasteFallback(
	read: () => Promise<File | null>,
	attach: (file: File) => void,
	fail: (error: unknown) => void,
) {
	let generation = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	function cancel() {
		generation++;
		clearTimeout(timer);
	}
	function request(delay: number) {
		cancel();
		const ticket = generation;
		timer = setTimeout(async () => {
			try {
				const file = await read();
				if (ticket === generation && file) attach(file);
			} catch (error) {
				if (ticket === generation) fail(error);
			}
		}, delay);
	}
	return { cancel, shortcut: () => request(150), emptyPaste: () => request(0) };
}
