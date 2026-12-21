/**
 * Pure helpers that fold pi's wire events into renderable transcript items.
 *
 * pi's wire protocol is delta-only for streaming (see docs/json.md), so the UI
 * builds a live assistant message from `message_update` deltas and replaces it
 * with the authoritative message from `message_end`.
 */
import { textOfContent } from "@shared/domain/content";
import type { Locale } from "@shared/domain/settings";
import type {
	AssistantMessage,
	ImageContent,
	ThinkingContent,
	ToolCallContent,
	TranscriptMessage,
} from "@shared/protocol/types";

import { translate } from "../../../i18n/messages";
import { clampOutput, clampToolArguments } from "./transcript-reducer";

export { textOfContent };
export {
	activeBlock,
	activeStreamingBlock,
	applyToolPatches,
	clampOutput,
	createStreamingState,
	reduceEvent,
	type ActiveBlock,
	type StreamingState,
} from "./transcript-reducer";

let syntheticId = 0;
export function nextId(prefix = "item"): string {
	syntheticId += 1;
	return `${prefix}-${Date.now().toString(36)}-${syntheticId}`;
}

/** Resets id generation; only used by tests. */
export function resetIds(): void {
	syntheticId = 0;
}

export type TranscriptItemKind = "user" | "assistant" | "tool" | "system" | "bash" | "custom" | "notice";

export interface ToolRun {
	displayKey?: string;
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	status: "running" | "success" | "error";
	output: string;
	/** Image blocks of the tool result (e.g. `read` on a picture); kept out of `output`. */
	images?: ImageContent[];
	details?: unknown;
	durationMs?: number;
	startedAt: number;
}

export interface TranscriptItem {
	/** Present on saved history. Live pi messages carry only their timestamp. */
	entryId?: string;
	displayKey?: string;
	id: string;
	kind: TranscriptItemKind;
	text?: string;
	thinking?: string;
	images?: ImageContent[];
	tool?: ToolRun;
	/**
	 * Tool calls of an assistant message, in content order. Text and thinking
	 * blocks are deliberately not kept — their words already live once in
	 * `text`/`thinking`, and retaining both copies made a long session hold
	 * every assistant message twice.
	 */
	blocks?: ToolCallContent[];
	/** Kind of the assistant message's last content block, which the active window follows. */
	lastBlock?: "text" | "thinking" | "toolCall";
	timestamp: number;
	model?: string;
	usage?: { input: number; output: number; totalTokens: number; cost: number };
	streaming?: boolean;
	stopReason?: string;
	errorMessage?: string;
	/**
	 * Milliseconds the one model response took, from pi's own monotonic clock. A
	 * prompt spans several of these — one per turn of the agent loop — so this is
	 * what a per-question length is summed from.
	 */
	durationMs?: number;
}

const IMAGE_MIME_TYPE = /^image\/[a-z0-9.+-]+$/i;

export function imagesOfContent(content: unknown): ImageContent[] {
	if (!Array.isArray(content)) return [];
	return content
		.map((block) => {
			if (block && typeof block === "object" && (block as { type?: string }).type === "image") {
				const image = block as { data?: unknown; mimeType?: unknown };
				if (
					typeof image.data === "string" &&
					image.data.length > 0 &&
					typeof image.mimeType === "string" &&
					IMAGE_MIME_TYPE.test(image.mimeType)
				) {
					return { type: "image" as const, data: image.data, mimeType: image.mimeType };
				}
			}
			return undefined;
		})
		.filter((value): value is ImageContent => Boolean(value));
}

function jsonLength(value: unknown): number {
	try {
		return (JSON.stringify(value) ?? "").length;
	} catch {
		return 0;
	}
}

/**
 * Characters a settled assistant message generated, mirroring `generatedChars` for
 * the streaming path: text, thinking and the name plus argument JSON of each call.
 * Used when a message arrives without deltas, so its calibration is not lost.
 */
export function assistantChars(message: AssistantMessage): number {
	let chars = 0;
	for (const block of message.content) {
		if (block.type === "text") chars += block.text.length;
		else if (block.type === "thinking") chars += block.thinking.length;
		else chars += block.name.length + jsonLength(block.arguments);
	}
	return chars;
}

/** Converts one settled pi message into transcript items. */
export function itemsFromMessage(message: TranscriptMessage, locale: Locale = "en"): TranscriptItem[] {
	switch (message.role) {
		case "user": {
			return [
				{
					id: nextId("user"),
					kind: "user",
					...(message.displayKey ? { displayKey: message.displayKey } : {}),
					text: textOfContent(message.content),
					images: imagesOfContent(message.content),
					timestamp: message.timestamp,
				},
			];
		}
		case "assistant": {
			const text = message.content
				.filter((block): block is { type: "text"; text: string } => block.type === "text")
				.map((block) => block.text)
				.join("\n\n");
			const thinking = message.content
				.filter((block): block is ThinkingContent => block.type === "thinking")
				.map((block) => block.thinking)
				.filter(Boolean)
				.join("\n\n");
			// Only the tool calls are kept as blocks; see `TranscriptItem.blocks`.
			const calls = message.content
				.filter((block): block is ToolCallContent => block.type === "toolCall")
				.map((call) => ({ ...call, arguments: clampToolArguments(call.arguments) as Record<string, unknown> }));
			const last = message.content[message.content.length - 1];
			return [
				{
					id: nextId("assistant"),
					kind: "assistant",
					text,
					thinking: thinking || undefined,
					blocks: calls.length > 0 ? calls : undefined,
					lastBlock:
						last?.type === "text" || last?.type === "thinking" || last?.type === "toolCall" ? last.type : undefined,
					timestamp: message.timestamp,
					model: message.model,
					usage: message.usage
						? {
								input: message.usage.input,
								output: message.usage.output,
								totalTokens: message.usage.totalTokens,
								cost: message.usage.cost?.total ?? 0,
							}
						: undefined,
					stopReason: message.stopReason,
					errorMessage: message.errorMessage,
					durationMs: message.durationMs,
				},
			];
		}
		case "bashExecution": {
			const bash = message;
			return [
				{
					id: nextId("bash"),
					kind: "bash",
					text: `$ ${bash.command}\n${bash.output}`,
					timestamp: bash.timestamp,
					stopReason: bash.exitCode === 0 ? "success" : "error",
				},
			];
		}
		case "custom": {
			const custom = message;
			if (!custom.display) return [];
			return [
				{ id: nextId("custom"), kind: "custom", text: textOfContent(custom.content), timestamp: custom.timestamp },
			];
		}
		case "compactionSummary": {
			const summary = message;
			return [
				{
					id: nextId("compaction"),
					kind: "notice",
					text: translate(locale, "transcript.compacted", {
						count: summary.tokensBefore.toLocaleString(locale === "zh" ? "zh-CN" : "en-US"),
					}),
					timestamp: summary.timestamp,
				},
			];
		}
		case "branchSummary": {
			const summary = message;
			return [
				{
					id: nextId("branch"),
					kind: "notice",
					text: translate(locale, "transcript.branchSummary", { summary: summary.summary }),
					timestamp: summary.timestamp,
				},
			];
		}
		default:
			// system prompts and toolResult messages are rendered elsewhere
			return [];
	}
}

/** Extracts renderable items from a settled message list, skipping system prompts. */
export function itemsFromMessages(messages: TranscriptMessage[], locale: Locale = "en"): TranscriptItem[] {
	const items: TranscriptItem[] = [];
	for (const message of messages) {
		if (message.role === "system" || message.role === "toolResult") continue;
		for (const item of itemsFromMessage(message, locale)) {
			if (message.entryId) item.entryId = message.entryId;
			items.push(item);
		}
	}
	return items;
}

/**
 * Which earlier or later copy of its text each user row is.
 *
 * `get_messages` carries no entry ids, so a row addresses its prompt by text, and
 * two identical prompts need a position to be told apart. Counting from the end is
 * what keeps the number stable while the conversation grows: the newest prompt of a
 * text is 0 when it is sent and still 0 after its reply, so a reveal that mounts
 * older history cannot shift what a row on screen points at. Only duplicated texts
 * are recorded; one prompt per text is the usual case, and an entry for every row
 * would grow a map with the transcript.
 */
export function promptPositions(items: readonly TranscriptItem[]): Map<string, number> {
	const totals = new Map<string, number>();
	for (const item of items) {
		if (item.kind === "user") totals.set(item.text ?? "", (totals.get(item.text ?? "") ?? 0) + 1);
	}
	const positions = new Map<string, number>();
	if ([...totals.values()].every((count) => count < 2)) return positions;

	const running = new Map<string, number>();
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index]!;
		if (item.kind !== "user") continue;
		const text = item.text ?? "";
		const behind = running.get(text) ?? 0;
		running.set(text, behind + 1);
		if ((totals.get(text) ?? 0) > 1) positions.set(item.id, behind);
	}
	return positions;
}

/**
 * How long each question in the transcript took, keyed by the assistant row that
 * closes it — the row whose footer quotes the number.
 *
 * A prompt is not one response: pi walks it through a loop of model calls and tool
 * runs, and every assistant message reports only its own share (`durationMs` from
 * pi's monotonic clock). The question's length is therefore wall clock, from the
 * first response of the group to the end of the last one, which charges the tool
 * time in between: the part of a task the user actually sits through.
 *
 * The first response's `timestamp` is when its model call began, not when the user
 * typed. That is deliberate — pi stamps a queued follow-up with the moment it was
 * sent but only delivers it after the run ahead of it settles, so measuring from
 * the prompt would count a wait the question never had.
 *
 * Nothing is recorded for a question still being answered, or one whose closing
 * response carried no duration (a stream that died, or a session pi stored before
 * it recorded the field): a partial span would read as a fast answer.
 */
export function promptDurations(items: readonly TranscriptItem[]): Map<string, number> {
	const durations = new Map<string, number>();
	let startedAt: number | undefined;
	// The closing response of the group so far; only the last one ends the question.
	let last: TranscriptItem | undefined;

	const close = () => {
		const end = last?.durationMs === undefined ? undefined : last.timestamp + last.durationMs;
		if (last && startedAt !== undefined && end !== undefined && Number.isFinite(end) && end >= startedAt) {
			durations.set(last.id, end - startedAt);
		}
		startedAt = undefined;
		last = undefined;
	};

	for (const item of items) {
		if (item.kind === "user") {
			close();
			continue;
		}
		if (item.kind !== "assistant") continue;
		startedAt ??= item.timestamp;
		last = item;
	}
	close();
	return durations;
}

/** Tool runs derived from settled toolResult messages. */
export function toolsFromMessages(messages: TranscriptMessage[]): Record<string, ToolRun> {
	const tools: Record<string, ToolRun> = {};
	for (const message of messages) {
		if (message.role !== "toolResult") continue;
		const result = message;
		tools[result.toolCallId] = {
			toolCallId: result.toolCallId,
			toolName: result.toolName,
			args: {},
			status: result.isError ? "error" : "success",
			// The live path clamps at this size too (`applyToolPatches`); a restored
			// session must not hold more of a result than a live one would have.
			...(result.displayKey ? { displayKey: result.displayKey } : {}),
			output: clampOutput(textOfContent(result.content)),
			images: imagesOfContent(result.content),
			details: result.details,
			startedAt: result.timestamp,
		};
	}
	return tools;
}
