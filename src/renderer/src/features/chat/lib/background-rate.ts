import {
	DEFAULT_CHARS_PER_TOKEN,
	deltaChars,
	estimateTokens,
	liveRate,
	nextRateSample,
	type RateSample,
} from "../model";
import type { AgentEvent } from "@shared/protocol/types";
import type { StoreApi } from "../../../app/store-api";

interface BackgroundRateSampler {
	chars: number;
	sample?: RateSample;
	firstTokenAt?: number;
	rate?: number;
}

const backgroundSamplers = new Map<string, BackgroundRateSampler>();

export function forgetBackgroundSampler(key: string | undefined): void {
	if (key) backgroundSamplers.delete(key);
}

export function clearBackgroundSamplers(): void {
	backgroundSamplers.clear();
}

/** Measure each background stream independently, without building its transcript. */
export function measureBackgroundRate(bound: StoreApi, event: AgentEvent, now: number): void {
	const key = event.sessionKey;
	const path = event.sessionPath;
	if (!key || !path) return;
	if (event.type === "message_start") {
		if (event.message.role === "assistant") backgroundSamplers.set(key, { chars: 0 });
		return;
	}
	if (event.type === "message_end") {
		if (event.message.role === "assistant") backgroundSamplers.delete(key);
		return;
	}
	if (event.type === "response_usage") {
		backgroundSamplers.set(key, { chars: 0 });
		return;
	}
	if (event.type !== "message_update") return;
	const sampler = backgroundSamplers.get(key);
	if (!sampler) return;
	const chars = deltaChars(event.assistantMessageEvent);
	if (chars <= 0) return;
	sampler.chars += chars;
	if (sampler.firstTokenAt === undefined) sampler.firstTokenAt = now;
	const tokens = estimateTokens(sampler.chars, DEFAULT_CHARS_PER_TOKEN);
	const previous = sampler.sample ?? { tokens: 0, timestamp: sampler.firstTokenAt };
	const sample = nextRateSample(previous, tokens, now);
	if (sample === undefined || sample === previous) return;
	const rate = liveRate(previous, sample, sampler.rate);
	sampler.sample = sample;
	if (rate === undefined) return;
	sampler.rate = rate;
	bound.set((prev) => ({ sessionRates: { ...prev.sessionRates, [path]: rate } }));
}
