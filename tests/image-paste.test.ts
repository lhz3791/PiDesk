import { afterEach, describe, expect, it, vi } from "vitest";

import {
	nativeImageFile as clipboardFile,
	imagePasteFallback,
} from "../src/renderer/src/features/chat/lib/image-paste";
import { MAX_IMAGE_BYTES } from "../src/renderer/src/features/chat/lib/attachments";

describe("WebKit image paste", () => {
	afterEach(() => vi.useRealTimers());

	it.each([
		["\x89PNG\r\n\x1a\n", "image/png"],
		["\xff\xd8\xff", "image/jpeg"],
		["RIFF1234WEBP", "image/webp"],
		["GIF89a", "image/gif"],
	])("wraps %s in the normal attachment path", async (prefix, mime) => {
		const bytes = Uint8Array.from(prefix, (char) => char.charCodeAt(0));
		const file = clipboardFile(bytes.buffer);
		expect(file?.type).toBe(mime);
		expect(await file?.arrayBuffer()).toEqual(bytes.buffer);
	});

	it("distinguishes absent, oversized and non-image data", () => {
		expect(clipboardFile(new ArrayBuffer(0))).toBeNull();
		expect(() => clipboardFile(new ArrayBuffer(MAX_IMAGE_BYTES + 1))).toThrow("image-limit");
		expect(() => clipboardFile(new TextEncoder().encode("file:///private").buffer)).toThrow();
	});

	it("allows regular text and file paste to cancel the native shortcut fallback", async () => {
		vi.useFakeTimers();
		const read = vi.fn(async () => null);
		const paste = imagePasteFallback(read, vi.fn(), vi.fn());
		paste.shortcut();
		paste.cancel();
		await vi.runAllTimersAsync();
		expect(read).not.toHaveBeenCalled();
	});

	it("handles empty and missing paste events once per gesture", async () => {
		vi.useFakeTimers();
		const file = new File(["fake"], "test.png");
		const attach = vi.fn();
		const paste = imagePasteFallback(async () => file, attach, vi.fn());
		paste.shortcut();
		paste.emptyPaste();
		await vi.runAllTimersAsync();
		expect(attach).toHaveBeenCalledExactlyOnceWith(file);
		paste.shortcut();
		await vi.runAllTimersAsync();
		expect(attach).toHaveBeenCalledTimes(2);
	});

	it("ignores late replies after switching drafts and surfaces live failures", async () => {
		vi.useFakeTimers();
		const attach = vi.fn();
		const fail = vi.fn();
		let resolve!: (file: File) => void;
		const read = vi.fn(
			() =>
				new Promise<File>((done) => {
					resolve = done;
				}),
		);
		const paste = imagePasteFallback(read, attach, fail);
		paste.emptyPaste();
		await vi.advanceTimersByTimeAsync(1);
		paste.cancel();
		resolve(new File(["content"], "late.png"));
		await vi.runAllTimersAsync();
		expect(attach).not.toHaveBeenCalled();
		read.mockRejectedValueOnce("image-limit");
		paste.emptyPaste();
		await vi.runAllTimersAsync();
		expect(fail).toHaveBeenCalledExactlyOnceWith("image-limit");
	});
});
