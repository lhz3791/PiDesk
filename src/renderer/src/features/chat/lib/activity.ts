import { assistantParts } from "./assistant-content";
import type { ToolCall } from "./tool-groups";
import type { StreamingState, TranscriptItem } from "./transcript";

export interface Thought {
	key: string;
	thought: string;
	startedAt?: number;
}

export interface Activity {
	type: "activity";
	key: string;
	calls: ToolCall[];
	entries: (ToolCall | Thought)[];
	activeThought?: Thought;
}

export type DisplayPart = Activity | { type: "text"; key: string; value: string; streaming: boolean };

export type DisplayRow = TranscriptItem & { parts?: DisplayPart[] };

/** Keep references to individual calls and thoughts so expanding a group
 * can replay them in order without flattening tool output into the summary. */
export function displayParts(source: DisplayRow | StreamingState, thinkingIndex?: number): DisplayPart[] {
	const live = "itemId" in source;
	if (!live && source.parts) return source.parts;
	const id = live ? source.itemId : source.id;
	const calls = live ? Object.values(source.toolCalls) : (source.blocks ?? []);
	const parts = assistantParts(source, calls.length);
	if (live && thinkingIndex !== undefined && parts.at(-1)?.index !== thinkingIndex)
		parts.push({ type: "thinking", index: thinkingIndex, value: "" });
	const result: DisplayPart[] = [];
	let group: Activity | undefined;
	for (const part of parts) {
		const key = id + ":" + part.index;
		if (part.type === "text") {
			result.push({ type: "text", key, value: part.value, streaming: live });
			group = undefined;
			continue;
		}
		if (!group) {
			group = { type: "activity", key, calls: [], entries: [] };
			result.push(group);
		}
		if (part.type !== "tools") {
			const entry: Thought = { key, thought: part.value };
			if (live && thinkingIndex === part.index) {
				entry.startedAt = source.thinkingStartedAt;
				group.activeThought = entry;
			}
			group.entries.push(entry);
		} else {
			for (let i = part.from; i < part.to; i++) {
				const call = calls[i];
				if (call) {
					group.calls.push(call);
					group.entries.push(call);
				}
			}
		}
	}
	return result;
}

/** Only append to a freshly built display list, never to cached history. */
export function appendParts(parts: DisplayPart[], next: DisplayPart[]) {
	const tail = parts.at(-1);
	const head = next[0];
	if (tail?.type === "activity" && head?.type === "activity") {
		tail.calls.push(...head.calls);
		tail.entries.push(...head.entries);
		tail.activeThought = head.activeThought;
		parts.push(...next.slice(1));
	} else parts.push(...next);
}

export function continueParts(prefix: DisplayPart[], live: DisplayPart[]) {
	if (!prefix.length) return live;
	const parts = prefix.slice();
	const tail = parts.at(-1);
	if (tail?.type === "activity" && live[0]?.type === "activity") {
		parts[parts.length - 1] = { ...tail, calls: tail.calls.slice(), entries: tail.entries.slice() };
	}
	appendParts(parts, live);
	return parts;
}

export function canContinue(item?: DisplayRow): item is DisplayRow {
	if (item?.kind !== "assistant" || item.errorMessage || item.stopReason === "error" || item.stopReason === "aborted")
		return false;
	if (item.parts) return item.parts.at(-1)?.type === "activity";
	if (!item.blocks?.length && !item.thinking) return false;
	return !item.text?.trim() || displayParts(item).at(-1)?.type === "activity";
}
