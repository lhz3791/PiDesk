import type { AgentEvent } from "@shared/protocol/types";
import type { StoreApi } from "../../../app/store-api";
import { DEFAULT_CHARS_PER_TOKEN } from "./throughput";
import { createStreamingState, type StreamingState } from "./transcript";
import { foldMessageTiming, timingFields, type MessageTiming } from "./message-timing";

type Sampler = MessageTiming & { streaming: StreamingState | null; rate?: number };
const backgroundSamplers = new Map<string, Sampler>();

export function forgetBackgroundSampler(key: string | undefined): void {
	if (key) backgroundSamplers.delete(key);
}

export function clearBackgroundSamplers(): void {
	backgroundSamplers.clear();
}

/** Share the visible sampler without retaining the background transcript or arguments. */
export function measureBackgroundRate(
	bound: StoreApi,
	event: AgentEvent,
	now: number,
	snapshot?: MessageTiming & { streaming: StreamingState | null; liveRate?: number },
): void {
	const key = event.sessionKey;
	const path = event.sessionPath;
	if (!key || !path) return;
	if (event.type === "agent_start") {
		backgroundSamplers.set(key, {
			...timingFields(),
			charsPerToken: snapshot?.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN,
			streaming: null,
		});
		return;
	}
	if (
		![
			"message_start",
			"message_update",
			"response_usage",
			"session_stats",
			"message_end",
			"tool_execution_start",
		].includes(event.type)
	)
		return;
	let sampler = backgroundSamplers.get(key);
	if (!sampler) {
		const stream = snapshot?.streaming;
		sampler = {
			...timingFields(snapshot),
			rate: snapshot?.liveRate,
			streaming: stream
				? {
						...createStreamingState(),
						streamedThinking: stream.streamedThinking,
						hasResponseUsage: stream.hasResponseUsage,
					}
				: null,
		};
		backgroundSamplers.set(key, sampler);
	}
	if (event.type === "message_start" && event.message.role === "assistant") sampler.streaming = createStreamingState();
	if (event.type === "message_update") {
		sampler.streaming ??= createStreamingState();
		const update = event.assistantMessageEvent;
		if (update.type === "thinking_delta" && update.delta.trim()) sampler.streaming.streamedThinking = true;
	}
	if (event.type === "response_usage" && sampler.streaming) sampler.streaming.hasResponseUsage = true;
	const patch = foldMessageTiming(event, sampler, sampler.streaming, now, sampler.rate);
	Object.assign(sampler, patch);
	if (event.type === "message_end" && event.message.role === "assistant") sampler.streaming = null;
	const rate = patch.rate;
	if (rate !== undefined) bound.set((prev) => ({ sessionRates: { ...prev.sessionRates, [path]: rate } }));
}
