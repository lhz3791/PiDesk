import type { TauriCore } from "../../../app/bridge-tauri";
import { nativeImageFile } from "./image-paste";

interface Selection {
	files: string[];
	images: Array<{ name: string; id: number } | { name: string; error: string }>;
	overflow: boolean;
	invalid: boolean;
}

type PickerIssue = "picker" | "overflow" | "image-limit" | "image-read";

/** Ordinary files are references only. For images the native side hands out
 * single-use IDs, so even a large selection never crosses IPC as a JSON blob. */
export async function pickAttachments(
	core: Pick<TauriCore, "invoke">,
	labels: [string, string, string, string, string],
	room: number,
	current: () => boolean,
	report: (issue: PickerIssue, name?: string) => void,
) {
	const selection = (await core.invoke("pick_attachments", { labels, room })) as Selection | null;
	if (!selection) return;
	if (current() && selection.invalid) report("picker");
	if (current() && selection.overflow) report("overflow");
	const images: File[] = [];
	for (const item of selection.images) {
		if ("error" in item) {
			if (current()) report(item.error === "image-limit" ? "image-limit" : "image-read", item.name);
			continue;
		}
		try {
			const payload = await core.invoke("take_attachment", { id: item.id, discard: !current() });
			if (!current()) continue;
			const image = nativeImageFile(payload, item.name);
			if (image) images.push(image);
			else report("image-read", item.name);
		} catch (error) {
			if (current()) report(error === "image-limit" ? "image-limit" : "image-read", item.name);
		}
	}
	if (current() && (images.length || selection.files.length)) return { images, paths: selection.files };
}
