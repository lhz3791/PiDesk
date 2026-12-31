/**
 * Streaming reducer and tool-run patch helpers for the live transcript.
 */
import { textOfContent } from "@shared/domain/content";
import type { AgentEvent, ImageContent } from "@shared/protocol/types";

import { insertPosition, updateProse, type BlockPosition } from "./assistant-content";
import { imagesOfContent, itemsFromMessage, nextId, type ToolRun, type TranscriptItem } from "./transcript";

const MAX_OUTPUT = 20_000;

export function clampOutput(text: string): string {
	return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… truncated in view` : text;
}

/**
 * Bounds every string inside a tool call's arguments. A `write` call carries the
 * whole file it is about to create, and arguments are display data only — the
 * run itself already happened — so a long session must not keep each of those
 * payloads alive for the chips that summarize them.
 */
export function clampToolArguments(value: unknown, depth = 0): unknown {
	if (typeof value === "string") {
		return value.length > MAX_OUTPUT ? `${value.slice(0, MAX_OUTPUT)}\n… truncated in view` : value;
	}
	if (depth >= 4 || value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map((entry) => clampToolArguments(entry, depth + 1));
	const clamped: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value)) clamped[key] = clampToolArguments(entry, depth + 1);
	return clamped;
}

/** Incremental streaming assistant state. */
export interface StreamingState {
	itemId: string;
	/** Per-response usage already settled this message. Skip its aggregate count. */
	hasResponseUsage?: boolean;
	/** A final thinking snapshot alone does not establish a timed reasoning stream. */
	streamedThinking?: boolean;
	/** Local clock for the current reasoning block, independent of the prompt. */
	thinkingStartedAt?: number;
	order?: BlockPosition[];
	text: string;
	thinking: string;
	/** `argsChars` is the streamed argument length: the live rate needs the count,
	 * the executable arguments arrive with the settled tool call, so buffering the
	 * growing JSON would only copy a string no reader wants. */
	toolCalls: Record<number, { id: string; name: string; argsChars: number }>;
	timestamp: number;
	/**
	 * The provider error the stream died on, if it did. pi sends it as a
	 * `{type: "error"}` stream event; without holding onto it the reason never
	 * reaches the transcript unless a later `message_end` repeats it.
	 */
	streamError?: string;
}

export function createStreamingState(): StreamingState {
	return {
		itemId: nextId("stream"),
		text: "",
		thinking: "",
		streamedThinking: false,
		toolCalls: {},
		timestamp: Date.now(),
	};
}

/** A stream can settle without message_end. Only keep calls that actually
 * finished, so an interrupted draft cannot leave a permanently running chip. */
export function interruptedItem(state: StreamingState, tools: Record<string, ToolRun>): TranscriptItem {
	const blocks: NonNullable<TranscriptItem["blocks"]> = [];
	const order = state.order?.filter((block) => {
		if (block.type !== "toolCall") return true;
		const call = state.toolCalls[block.index];
		const run = call && tools[call.id];
		if (!call || !run || run.status === "running") return false;
		blocks.push({ type: "toolCall", id: call.id, name: call.name, arguments: {} });
		return true;
	});
	return {
		id: state.itemId,
		kind: "assistant",
		text: state.text,
		thinking: state.thinking || undefined,
		timestamp: state.timestamp,
		order,
		blocks: blocks.length ? blocks : undefined,
		lastBlock: order?.at(-1)?.type,
		...(state.streamError ? { errorMessage: state.streamError, stopReason: "error" } : {}),
	};
}

/** Only the current thought or the most recent tool can have a live preview. */
export interface ActiveBlock {
	/** The current activity determines the collapsed row's label. */
	kind: "thinking" | "tool";
	/** Item id for reasoning, tool call id for a tool call. */
	id: string;
}

/** Settled thoughts never reopen, including a turn that ended without an answer. */
export function activeBlock(
	items: (Pick<TranscriptItem, "id" | "thinking" | "blocks" | "lastBlock"> & Partial<Pick<TranscriptItem, "kind">>)[],
): ActiveBlock | undefined {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index]!;
		if (item.kind && item.kind !== "assistant") continue;
		const calls = item.blocks ?? [];
		const last = calls[calls.length - 1];
		if (item.lastBlock === "toolCall") {
			return last?.id ? { kind: "tool", id: last.id } : undefined;
		}
		return undefined;
	}
	return undefined;
}

/** Same rule for the live turn, where thinking text and tool calls are kept apart. */
export function activeStreamingBlock(
	streaming: StreamingState,
	isRunning: (toolCallId: string) => boolean,
): ActiveBlock | undefined {
	// A preceding tool can still lack its final status when the next thought arrives.
	const latest = streaming.order?.at(-1);
	if (latest?.type === "thinking")
		return latest.finished || streaming.streamError ? undefined : { kind: "thinking", id: streaming.itemId };
	const calls = Object.values(streaming.toolCalls).filter((call) => call.id);
	const last = calls.at(-1);
	if (last && isRunning(last.id)) return { kind: "tool", id: last.id };
	if (latest?.type === "text") return undefined;
	if (latest?.type === "toolCall" && last) return { kind: "tool", id: last.id };
	if (/\S/.test(streaming.text)) return undefined;
	if (/\S/.test(streaming.thinking)) return { kind: "thinking", id: streaming.itemId };
	if (last) return { kind: "tool", id: last.id };
	return undefined;
}

// Pi may repeat the last delta verbatim or finish an earlier block after a
// new one started. Change the order reference so the preview repaints either
// way when the current thought ends, without copying its text.
function finishThinking(state: StreamingState, index?: number): StreamingState {
	const order = state.order;
	const last = order?.at(-1);
	if (!order || last?.type !== "thinking" || last.finished || (index !== undefined && index !== last.index))
		return state;
	return {
		...state,
		thinkingStartedAt: undefined,
		order: [...order.slice(0, -1), { ...last, finished: true }],
	};
}

interface ToolPatch {
	displayKey?: string;
	toolCallId: string;
	toolName?: string;
	args?: Record<string, unknown>;
	status?: ToolRun["status"];
	output?: string;
	images?: ImageContent[];
	details?: unknown;
}

interface Reduction {
	/** `undefined` means "unchanged", `null` means "no stream is active". */
	streaming?: StreamingState | null;
	/** Items to append to the transcript. */
	append?: TranscriptItem[];
	/** Tool-run patches keyed by tool call id. */
	toolPatches?: ToolPatch[];
	/** A user message pi echoed back (used to reconcile optimistic entries). */
	userEcho?: {
		entryId?: string;
		text: string;
		images?: ImageContent[];
		displayKey?: string;
		timestamp: number;
		/** A provisional ACP steer start shown before its final echo arrives. */
		pending?: boolean;
	};
}

function patchToolCall(
	streaming: StreamingState,
	index: number,
	patch: Partial<{ id: string; name: string; argsChars: number }>,
): StreamingState {
	const entry = streaming.toolCalls[index] ?? { id: "", name: "", argsChars: 0 };
	return {
		...streaming,
		order: streaming.toolCalls[index] ? streaming.order : insertPosition(streaming.order, { type: "toolCall", index }),
		toolCalls: {
			...streaming.toolCalls,
			[index]: {
				id: patch.id ?? entry.id,
				name: patch.name ?? entry.name,
				argsChars: patch.argsChars ?? entry.argsChars,
			},
		},
	};
}

/** Folds a single wire event into renderable state. Pure apart from id generation. */
export function reduceEvent(event: AgentEvent, current: StreamingState | null): Reduction {
	switch (event.type) {
		case "message_start": {
			const message = event.message;
			if (message.role === "user") {
				if (!event.steer) return {};
				const images = imagesOfContent(message.content);
				return {
					userEcho: {
						...(message.entryId ? { entryId: message.entryId } : {}),
						text: textOfContent(message.content),
						...(message.displayKey ? { displayKey: message.displayKey } : {}),
						...(images.length ? { images } : {}),
						timestamp: message.timestamp,
						pending: true,
					},
				};
			}
			if (message.role !== "assistant") return {};
			return { streaming: createStreamingState() };
		}
		case "response_usage":
			return current ? { streaming: { ...current, hasResponseUsage: true } } : {};
		case "message_update": {
			const update = event.assistantMessageEvent;
			// ACP and Codex can move straight to a tool or prose without thinking_end.
			// Stop the clock before that work, ignoring late updates to older blocks.
			const state = current ?? createStreamingState();
			const streaming =
				"contentIndex" in update && update.contentIndex > (state.order?.at(-1)?.index ?? -1)
					? finishThinking(state)
					: state;
			switch (update.type) {
				case "text_delta":
					return { streaming: updateProse(streaming, "text", update.contentIndex, update.delta) };
				case "thinking_delta": {
					const next = updateProse(streaming, "thinking", update.contentIndex, update.delta);
					if (
						next !== streaming &&
						next.order?.at(-1)?.index === update.contentIndex &&
						streaming.order?.at(-1)?.index !== update.contentIndex
					)
						next.thinkingStartedAt = Date.now();
					if (!next.streamedThinking && update.delta.trim()) return { streaming: { ...next, streamedThinking: true } };
					return { streaming: next };
				}
				case "text_end":
					return { streaming: updateProse(streaming, "text", update.contentIndex, update.content, true) };
				case "thinking_end": {
					const next = updateProse(streaming, "thinking", update.contentIndex, update.content, true);
					return { streaming: finishThinking(next, update.contentIndex) };
				}
				case "thinking_start": {
					if (update.contentIndex <= (streaming.order?.at(-1)?.index ?? -1)) return { streaming };
					return {
						streaming: {
							...streaming,
							thinkingStartedAt: Date.now(),
							order: insertPosition(streaming.order, {
								type: "thinking",
								index: update.contentIndex,
								start: streaming.thinking.length,
							}),
						},
					};
				}
				case "text_start":
					return { streaming };
				case "done":
					return { streaming: finishThinking(streaming) };
				case "toolcall_start":
					return {
						streaming: patchToolCall(streaming, update.contentIndex, {
							id: update.id,
							name: update.toolName,
						}),
					};
				case "toolcall_progress":
				case "toolcall_delta": {
					const entry = streaming.toolCalls[update.contentIndex];
					const chars = update.type === "toolcall_progress" ? update.chars : update.delta.length;
					return {
						streaming: patchToolCall(streaming, update.contentIndex, {
							argsChars: (entry?.argsChars ?? 0) + chars,
						}),
					};
				}
				case "toolcall_end":
					return {
						streaming: patchToolCall(streaming, update.contentIndex, {
							id: update.toolCall.id,
							name: update.toolCall.name,
						}),
					};
				case "error":
					return { streaming: { ...finishThinking(streaming), streamError: update.error || update.reason } };
				default:
					return { streaming };
			}
		}
		case "message_end": {
			const message = event.message;
			if (message.role === "user") {
				const images = imagesOfContent(message.content);
				return {
					userEcho: {
						...(message.entryId ? { entryId: message.entryId } : {}),
						text: textOfContent(message.content),
						...(message.displayKey ? { displayKey: message.displayKey } : {}),
						...(images.length ? { images } : {}),
						timestamp: message.timestamp,
					},
				};
			}
			if (message.role === "assistant") {
				const append = itemsFromMessage(message);
				// Keep the disclosure identity when a live thought settles.
				if (current && append[0]) append[0].id = current.itemId;
				return { streaming: null, append };
			}
			if (message.role === "toolResult") {
				return {
					toolPatches: [
						{
							toolCallId: message.toolCallId,
							toolName: message.toolName,
							status: message.isError ? "error" : "success",
							...(message.displayKey ? { displayKey: message.displayKey } : {}),
							output: textOfContent(message.content),
							images: imagesOfContent(message.content),
							details: message.details,
						},
					],
				};
			}
			return { append: itemsFromMessage(message) };
		}
		case "tool_execution_start":
			return {
				toolPatches: [
					{
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						args: event.args ?? {},
						status: "running",
						output: "",
					},
				],
			};
		case "tool_execution_update":
			return {
				toolPatches: [
					{
						toolCallId: event.toolCallId,
						args: event.args && Object.keys(event.args).length ? event.args : undefined,
						output: event.partialResult ? textOfContent(event.partialResult.content) : undefined,
						images: event.partialResult ? imagesOfContent(event.partialResult.content) : undefined,
					},
				],
			};
		case "tool_execution_end":
			return {
				toolPatches: [
					{
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						status: event.isError ? "error" : "success",
						...(event.result?.displayKey ? { displayKey: event.result.displayKey } : {}),
						output: textOfContent(event.result?.content),
						images: imagesOfContent(event.result?.content),
						details: event.result?.details,
					},
				],
			};
		default:
			return {};
	}
}

/** Applies tool patches to a tool-run map. */
export function applyToolPatches(tools: Record<string, ToolRun>, patches: ToolPatch[]): Record<string, ToolRun> {
	let next = tools;
	for (const patch of patches) {
		const existing: ToolRun = next[patch.toolCallId] ?? {
			toolCallId: patch.toolCallId,
			toolName: patch.toolName ?? "tool",
			args: {},
			status: "running",
			output: "",
			startedAt: Date.now(),
		};
		const output = patch.output !== undefined ? clampOutput(patch.output) : existing.output;
		if (
			next[patch.toolCallId] &&
			!patch.status &&
			!patch.toolName &&
			!patch.args &&
			patch.details === undefined &&
			!patch.displayKey &&
			!existing.displayKey &&
			!patch.images?.length &&
			!existing.images?.length &&
			existing.output === output
		)
			continue;
		if (next === tools) next = { ...tools };
		next[patch.toolCallId] = {
			...existing,
			toolName: patch.toolName ?? existing.toolName,
			args: patch.args ? (clampToolArguments(patch.args) as Record<string, unknown>) : existing.args,
			status: patch.status ?? existing.status,
			displayKey: patch.output !== undefined ? patch.displayKey : existing.displayKey,
			output,
			images: patch.images ?? existing.images,
			details: patch.details ?? existing.details,
		};
	}
	return next;
}

interface TranscriptState {
	items: TranscriptItem[];
	tools: Record<string, ToolRun>;
	streaming: StreamingState | null;
}

/** Keeps non-empty interrupted drafts above any trailing pending user sends. */
export function flushStreamingDraft(
	items: TranscriptItem[],
	streaming: StreamingState | null,
	tools: Record<string, ToolRun>,
) {
	if (!streaming) return undefined;
	const item = interruptedItem(streaming, tools);
	if (!item.text && !item.thinking && !item.blocks?.length && !item.errorMessage) return undefined;
	return appendBeforePending(items, [item]);
}

/** Unconfirmed sends stay below the response that is still streaming. */
export function pendingUserStart(items: TranscriptItem[]): number {
	let start = items.length;
	while (start && items[start - 1]?.kind === "user" && items[start - 1]?.streaming) start--;
	return start;
}

function appendBeforePending(items: TranscriptItem[], rows: TranscriptItem[]): TranscriptItem[] {
	const start = pendingUserStart(items);
	if (start === items.length) return [...items, ...rows];
	return [...items.slice(0, start), ...rows, ...items.slice(start)];
}

/** Both columns reconcile optimistic rows, attachments and tool results identically. */
export function transcriptPatch(state: TranscriptState, event: AgentEvent): Partial<TranscriptState> {
	const reduction = reduceEvent(event, state.streaming);
	const patch: Partial<TranscriptState> = {};
	if (reduction.streaming !== undefined) patch.streaming = reduction.streaming;

	if (reduction.append?.length) patch.items = appendBeforePending(state.items, reduction.append);

	if (reduction.userEcho) {
		const echo = reduction.userEcho;
		if (echo.pending) {
			// The sender already shows an optimistic row with the same text; another
			// connected view (or a mid-turn reload) has no such row and needs one now.
			const shown = state.items.some((item) => item.kind === "user" && item.streaming && item.text === echo.text);
			if (!shown) {
				const { pending: _pending, ...fields } = echo;
				patch.items = [...state.items, { id: nextId("user"), kind: "user", ...fields, streaming: true }];
			}
		} else {
			// Prefer a pending row with the same text. Falling back to the first pending
			// row keeps extension-transformed echoes working, without letting a stale row
			// from a handled prompt consume this message's echo.
			const matching = state.items.findIndex(
				(item) => item.kind === "user" && item.streaming && item.text === echo.text,
			);
			const index =
				matching !== -1 ? matching : state.items.findIndex((item) => item.kind === "user" && item.streaming);
			const current = state.items[index];
			const { pending: _pending, ...fields } = echo;
			const row: TranscriptItem = {
				id: current?.id ?? nextId("user"),
				kind: "user",
				...fields,
				images: echo.displayKey || echo.images?.length ? echo.images : current?.images,
				streaming: false,
			};
			const rest = current ? state.items.filter((_, i) => i !== index) : state.items;
			patch.items = appendBeforePending(rest, [row]);
		}
	}

	if (reduction.toolPatches?.length) patch.tools = applyToolPatches(state.tools, reduction.toolPatches);

	return patch;
}
