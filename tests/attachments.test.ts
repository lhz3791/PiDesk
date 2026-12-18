/**
 * Composer image attachments.
 *
 * The browser-only parts (FileReader, DataTransfer) are thin wrappers; the checks
 * live in the pure helpers so they can be tested in the node environment.
 */
import { describe, expect, it } from "vitest";

import {
	MAX_IMAGES,
	attachmentFromDataUrl,
	decodeDataUrl,
	formatBytes,
	imageFilesFromDataTransfer,
	isSupportedImageType,
	toImageContent,
} from "../src/renderer/src/features/chat/lib/attachments";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

describe("decodeDataUrl", () => {
	it("splits mime type and payload", () => {
		expect(decodeDataUrl(PNG)).toEqual({ mimeType: "image/png", data: "iVBORw0KGgo=" });
	});

	it("rejects non-data URLs and empty payloads", () => {
		expect(decodeDataUrl("https://example.com/a.png")).toBeNull();
		expect(decodeDataUrl("data:image/png,not-base64")).toBeNull();
		expect(decodeDataUrl("data:image/png;base64,")).toBeNull();
	});
});

describe("isSupportedImageType", () => {
	it("accepts the formats providers understand", () => {
		for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
			expect(isSupportedImageType(type)).toBe(true);
		}
	});

	it("rejects everything else", () => {
		expect(isSupportedImageType("image/svg+xml")).toBe(false);
		expect(isSupportedImageType("application/pdf")).toBe(false);
		expect(isSupportedImageType("")).toBe(false);
	});
});

describe("attachmentFromDataUrl", () => {
	it("keeps the payload and fills in the metadata", () => {
		const attachment = attachmentFromDataUrl(PNG, { name: "shot.png", size: 1234 });
		expect(attachment).toMatchObject({
			type: "image",
			mimeType: "image/png",
			data: "iVBORw0KGgo=",
			name: "shot.png",
			size: 1234,
		});
		expect(attachment?.id).toMatch(/^image-/);
	});

	it("gives every attachment a distinct id", () => {
		const first = attachmentFromDataUrl(PNG);
		const second = attachmentFromDataUrl(PNG);
		expect(first?.id).not.toBe(second?.id);
	});

	it("derives the byte size when it is not supplied", () => {
		// base64 is 4/3 of the binary size.
		expect(attachmentFromDataUrl(GIF)?.size).toBe(Math.round(("R0lGODlhAQABAAAAACw=".length * 3) / 4));
	});

	it("falls back to a generic name", () => {
		expect(attachmentFromDataUrl(PNG)?.name).toBe("image");
	});

	it("rejects unsupported image types", () => {
		expect(attachmentFromDataUrl("data:image/svg+xml;base64,PHN2Zy8+")).toBeNull();
	});
});

describe("formatBytes", () => {
	it("uses KB below a megabyte and one decimal above", () => {
		expect(formatBytes(900)).toBe("1 KB");
		expect(formatBytes(64 * 1024)).toBe("64 KB");
		expect(formatBytes(10 * 1024 * 1024)).toBe("10 MB");
		expect(formatBytes(1.44 * 1024 * 1024)).toBe("1.4 MB");
	});
});

describe("toImageContent", () => {
	it("drops the UI-only fields", () => {
		const attachment = attachmentFromDataUrl(PNG, { name: "shot.png", size: 10 });
		expect(toImageContent([attachment!])).toEqual([{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }]);
	});
});

describe("imageFilesFromDataTransfer", () => {
	it("collects dropped and pasted files once each", () => {
		const file = { name: "a.png", type: "image/png", size: 1 } as File;
		const transfer = {
			items: [{ kind: "file", getAsFile: () => file }],
			files: [file],
		} as unknown as DataTransfer;
		expect(imageFilesFromDataTransfer(transfer)).toEqual([file]);
	});

	it("does not duplicate the same payload seen in both items and files", () => {
		// Clipboard `items[i].getAsFile()` and `files` are distinct objects with the
		// same metadata; collecting both used to attach a pasted image twice.
		const meta = { name: "image.png", type: "image/png", size: 42, lastModified: 1_700_000_000_000 };
		const fromItems = { ...meta } as File;
		const fromFiles = { ...meta } as File;
		const transfer = {
			items: [{ kind: "file", getAsFile: () => fromItems }],
			files: [fromFiles],
		} as unknown as DataTransfer;
		expect(imageFilesFromDataTransfer(transfer)).toHaveLength(1);
	});

	it("keeps files that only differ in content metadata", () => {
		const first = { name: "a.png", type: "image/png", size: 1, lastModified: 1 } as File;
		const second = { name: "a.png", type: "image/png", size: 2, lastModified: 1 } as File;
		const transfer = {
			items: [{ kind: "file", getAsFile: () => first }],
			files: [second],
		} as unknown as DataTransfer;
		expect(imageFilesFromDataTransfer(transfer)).toEqual([first, second]);
	});

	it("ignores text clipboard items", () => {
		const transfer = {
			items: [{ kind: "string", getAsFile: () => null }],
			files: [],
		} as unknown as DataTransfer;
		expect(imageFilesFromDataTransfer(transfer)).toEqual([]);
	});

	it("tolerates a missing transfer", () => {
		expect(imageFilesFromDataTransfer(null)).toEqual([]);
	});
});

describe("limits", () => {
	it("allows a handful of images per message", () => {
		expect(MAX_IMAGES).toBeGreaterThan(1);
		expect(MAX_IMAGES).toBeLessThanOrEqual(10);
	});
});
