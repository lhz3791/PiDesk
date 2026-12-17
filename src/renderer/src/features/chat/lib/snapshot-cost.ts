import type { ToolRun, TranscriptItem } from "./transcript";

interface View {
	items: TranscriptItem[];
	tools: Record<string, ToolRun>;
}
const costs = new WeakMap<View, number>();

/** Estimate once per switch, never per delta. Avoid JSON.stringify: a screenshot
 * should not need a second base64 copy just to decide whether to evict it. */
export function snapshotCost(view: View) {
	const cached = costs.get(view);
	if (cached !== undefined) return cached;
	let bytes = view.items.length * 256;
	for (const row of view.items) {
		bytes += 2 * ((row.text?.length ?? 0) + (row.thinking?.length ?? 0));
		for (const image of row.images ?? []) bytes += image.data?.length ?? 0;
		for (const block of row.blocks ?? []) {
			for (const arg of Object.values(block.arguments ?? {})) if (typeof arg === "string") bytes += 2 * arg.length;
		}
	}
	for (const tool of Object.values(view.tools)) {
		bytes += 256 + tool.output.length * 2;
		for (const image of tool.images ?? []) bytes += image.data?.length ?? 0;
		for (const arg of Object.values(tool.args)) if (typeof arg === "string") bytes += 2 * arg.length;
		const details = tool.details;
		if (details && typeof details === "object") {
			if ("patch" in details && typeof details.patch === "string") bytes += 2 * details.patch.length;
			if ("diff" in details && typeof details.diff === "string") bytes += 2 * details.diff.length;
		}
	}
	costs.set(view, bytes);
	return bytes;
}
