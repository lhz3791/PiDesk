import type { ToolCallContent } from "@shared/protocol/types";

import { appendParts, canContinue, displayParts, type DisplayRow } from "./activity";
import type { ToolRun, TranscriptItem } from "./transcript";

export type ToolCall = ToolCallContent | Pick<ToolCallContent, "id" | "name">;
export type Runs = Record<string, ToolRun>;

const EMPTY_ARGS = {};

export function toolArgs(call: ToolCall, run?: ToolRun) {
	return run?.args && Object.keys(run.args).length ? run.args : "arguments" in call ? call.arguments : EMPTY_ARGS;
}

export function toolTitle(calls: ToolCall[]) {
	const counts = new Map<string, number>();
	for (const call of calls) {
		const name = call.name || "tool";
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	return Array.from(counts, ([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(" · ");
}

/** Keep showing the newest active input until every parallel call has settled. */
export function toolProgress(calls: ToolCall[], tools: Runs) {
	let running = 0;
	let failed = 0;
	let pending = false;
	let current: ToolCall | undefined;
	let latestStart = -Infinity;
	for (const call of calls) {
		const run = tools[call.id];
		if (!run) {
			pending = true;
			continue;
		}
		if (run.status !== "running") {
			if (run.status === "error") failed++;
			continue;
		}
		running++;
		const startedAt = run.startedAt ?? -Infinity;
		if (startedAt >= latestStart) {
			latestStart = startedAt;
			current = call;
		}
	}
	return { running, failed, pending, current, args: current && toolArgs(current, tools[current.id]) };
}

/** Skip unrelated prose deltas. The shallow selector also ignores stdout. */
export function progressSelector(calls: ToolCall[]) {
	let previous: Runs | undefined;
	let progress: ReturnType<typeof toolProgress>;
	return ({ tools }: { tools: Runs }) => {
		if (tools !== previous) {
			progress = toolProgress(calls, tools);
			previous = tools;
		}
		return progress;
	};
}

// Pi can end a message after each call. Join adjacent activities before
// pagination while retaining search targets for every source message.
export function groupToolRows(items: TranscriptItem[]) {
	const rows: DisplayRow[] = [];
	const owner = new Map<string, string>();
	for (const item of items) {
		const prev = rows.at(-1);
		if (
			item.kind === "assistant" &&
			!item.errorMessage &&
			item.stopReason !== "error" &&
			item.stopReason !== "aborted" &&
			canContinue(prev)
		) {
			const next = displayParts(item);
			if (next[0]?.type === "activity") {
				const parts = displayParts(prev);
				appendParts(parts, next);
				const blocks = prev.parts && prev.blocks ? prev.blocks : (prev.blocks?.slice() ?? []);
				if (item.blocks) blocks.push(...item.blocks);
				owner.set(item.id, prev.id);
				rows[rows.length - 1] = { ...prev, parts, blocks, timestamp: item.timestamp };
				continue;
			}
		}
		rows.push(item);
	}
	return { rows, owner };
}
