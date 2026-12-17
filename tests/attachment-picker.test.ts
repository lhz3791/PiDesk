import { describe, expect, it, vi } from "vitest";
import { pickAttachments } from "../src/renderer/src/features/chat/lib/attachment-picker";

const labels: Parameters<typeof pickAttachments>[1] = ["选择附件", "添加", "取消", "所有文件", "图片"];
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
const empty = { files: [], images: [], invalid: false, overflow: false };

describe("desktop attachment chooser", () => {
	it("leaves the draft alone on cancel", async () => {
		const invoke = vi.fn().mockResolvedValue(empty);
		const report = vi.fn();
		expect(await pickAttachments({ invoke }, labels, 4, () => true, report)).toBeUndefined();
		expect(invoke.mock.calls).toEqual([["pick_attachments", { labels, room: 4 }]]);
		expect(report).not.toHaveBeenCalled();
	});

	it("keeps document paths intact and only requests image bytes by ID", async () => {
		const files = ["/tmp/命令 (1).txt", "/tmp/code.ts"];
		const invoke = vi
			.fn()
			.mockResolvedValueOnce({ ...empty, files, images: [{ id: 3, name: "图片 1.PNG" }] })
			.mockResolvedValueOnce(png);
		const result = await pickAttachments({ invoke }, labels, 1, () => true, vi.fn());
		expect(invoke.mock.calls[1]).toEqual(["take_attachment", { id: 3, discard: false }]);
		expect(result?.paths).toEqual(files);
		expect(result?.images[0]).toMatchObject({ name: "图片 1.PNG", type: "image/png", size: 8 });
	});

	it("rejects fake images and reports size and count limits without losing valid files", async () => {
		const files = ["/tmp/notes"];
		const invoke = vi
			.fn()
			.mockResolvedValueOnce({
				...empty,
				files,
				overflow: true,
				images: [
					{ error: "image-limit", name: "huge.png" },
					{ id: 2, name: "fake.webp" },
				],
			})
			.mockResolvedValueOnce(new TextEncoder().encode("not a picture").buffer);
		const report = vi.fn();
		const result = await pickAttachments({ invoke }, labels, 2, () => true, report);
		expect(report.mock.calls).toEqual([["overflow"], ["image-limit", "huge.png"], ["image-read", "fake.webp"]]);
		expect(result).toEqual({ images: [], paths: files });
	});

	it("releases unconsumed images after switching drafts without reading them", async () => {
		let current = true;
		const invoke = vi
			.fn()
			.mockResolvedValueOnce({
				...empty,
				files: ["/tmp/notes"],
				images: [
					{ id: 1, name: "a.png" },
					{ id: 2, name: "b.png" },
				],
			})
			.mockImplementationOnce(async () => {
				current = false;
				return png;
			});
		const report = vi.fn();
		expect(await pickAttachments({ invoke }, labels, 2, () => current, report)).toBeUndefined();
		expect(invoke).toHaveBeenLastCalledWith("take_attachment", { id: 2, discard: true });
		expect(report).not.toHaveBeenCalled();
	});
});
