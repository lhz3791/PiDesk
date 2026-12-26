import type { AssistantContent } from "@shared/protocol/types";

import type { StreamingState } from "./transcript-reducer";

type Prose = "text" | "thinking";
export type BlockPosition =
	{ type: Prose; index: number; start: number; end?: number; finished?: true } | { type: "toolCall"; index: number };

/** Keep one searchable string per kind. Offsets preserve the order around tools
 * without retaining a second copy of every message in a long history. */
export function collectProse(content: AssistantContent[]) {
	const result = { text: "", thinking: "", order: [] as BlockPosition[] };
	for (const [index, block] of content.entries()) {
		const { type } = block;
		if (type === "toolCall") {
			result.order.push({ type, index });
		} else if (type === "text" || type === "thinking") {
			const value = block.type === "text" ? block.text : block.thinking;
			if (!value) continue;
			if (result[type]) result[type] += "\n\n";
			const start = result[type].length;
			result[type] += value;
			result.order.push({ type, index, start, end: result[type].length });
		}
	}
	return result;
}

export function insertPosition(order: BlockPosition[] = [], position: BlockPosition) {
	if ((order.at(-1)?.index ?? -1) < position.index) return [...order, position];
	return [...order, position].sort((a, b) => a.index - b.index);
}

export function updateProse(
	state: StreamingState,
	type: Prose,
	index: number,
	value: string,
	replace = false,
): StreamingState {
	if (!value) return state;
	const order = state.order ?? [];
	const last = order.at(-1);
	const text = state[type];
	// The hot path only appends a token. Reuse all previous block positions.
	if (last?.type === type && last.index === index) {
		return { ...state, [type]: (replace ? text.slice(0, last.start) : text) + value };
	}
	if (!last || index > last.index) {
		return { ...state, [type]: text + value, order: [...order, { type, index, start: text.length }] };
	}

	// A late end event replaces just its own block, even after newer deltas.
	const current = order.find((block) => block.index === index);
	const next = order.find((block) => block.type === type && block.index > index);
	const end = next?.type === type ? next.start : text.length;
	const start = replace && current?.type === type ? current.start : end;
	const shift = value.length - (end - start);
	const shifted = order.map((block) =>
		block.type === type && block.index > index ? { ...block, start: block.start + shift } : block,
	);
	return {
		...state,
		[type]: text.slice(0, start) + value + text.slice(end),
		order: current ? shifted : insertPosition(shifted, { type, index, start }),
	};
}

type Part = { type: Prose; index: number; value: string } | { type: "tools"; index: number; from: number; to: number };

/** Adjacent tools share a group. A progress message between calls ends that group. */
export function assistantParts(
	source: { text?: string; thinking?: string; order?: BlockPosition[] },
	callCount: number,
): Part[] {
	const { text = "", thinking = "", order } = source;
	const parts: Part[] = [];
	if (!order?.length) {
		if (thinking) parts.push({ type: "thinking", index: 0, value: thinking });
		if (text) parts.push({ type: "text", index: 1, value: text });
		if (callCount) parts.push({ type: "tools", index: 2, from: 0, to: callCount });
		return parts;
	}
	const end = { text: text.length, thinking: thinking.length };
	let to = callCount;
	for (let i = order.length - 1; i >= 0; i--) {
		const block = order[i]!;
		if (block.type === "toolCall") {
			let from = to - 1;
			while (order[i - 1]?.type === "toolCall") {
				i--;
				from--;
			}
			// Invisible whitespace between calls should not split a single group.
			const adjacent = parts.at(-1);
			if (adjacent?.type === "tools") {
				adjacent.from = from;
				adjacent.index = order[i]!.index;
			} else {
				parts.push({ type: "tools", index: order[i]!.index, from, to });
			}
			to = from;
		} else {
			const { type, index, start } = block;
			const value = (source[type] ?? "").slice(start, block.end ?? end[type]);
			end[type] = start;
			if (value.trim()) parts.push({ type, index, value });
		}
	}
	return parts.reverse();
}
