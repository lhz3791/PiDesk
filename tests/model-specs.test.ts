/**
 * Completing a bare listing from pi's catalog: how ids are matched, which
 * provider's description wins, and what a listed model is allowed to keep.
 */
import { describe, expect, it } from "vitest";

import {
	enrichModel,
	findKnownModel,
	indexKnownModels,
	isChatModel,
	normalizeModelId,
	type KnownModelSpec,
} from "../src/shared/domain/model-specs";
import type { ProviderModelSummary } from "../src/shared/protocol/types";

function entry(id: string, extra: Partial<KnownModelSpec> = {}): Record<string, unknown> {
	return {
		type: "chat",
		id,
		name: `Fancy ${id}`,
		api: "openai-completions",
		provider: "acme",
		baseUrl: "https://api.acme.example/v1",
		input: ["text"],
		reasoning: true,
		contextWindow: 200000,
		maxTokens: 32000,
		...extra,
	};
}

const listed: ProviderModelSummary = { id: "model-a", reasoning: false, input: ["text"] };

describe("model id matching", () => {
	it("files ids without case, prefixes or release dates", () => {
		expect(normalizeModelId(" models/GPT-X-2024-08-06 ")).toBe("gpt-x");
		expect(normalizeModelId("claude-x-latest")).toBe("claude-x");
		expect(normalizeModelId("model-20250101")).toBe("model");
		expect(normalizeModelId("deepseek-v4-flash-0731")).toBe("deepseek-v4-flash-0731");
	});

	it("indexes every catalog document and tolerates a broken one", () => {
		const index = indexKnownModels([
			{ "openai-completions": { "chat:a": entry("a") } },
			{ "anthropic-messages": { "chat:b": entry("b", { api: "anthropic-messages" }) } },
			{ "openai-completions": { "chat:no-id": { name: "no id" } } },
			null,
			"nonsense",
		]);
		expect([...index.keys()]).toEqual(["a", "b"]);
		expect(index.get("a")?.[0]).toMatchObject({ provider: "acme", contextWindow: 200000, reasoning: true });
	});

	it("prefers the provider behind the endpoint, then the protocol", () => {
		const index = indexKnownModels([
			{
				"openai-completions": {
					"chat:m": entry("m", { provider: "aaa", baseUrl: "https://other.example/v1", contextWindow: 8000 }),
					"chat:m2": entry("m", { provider: "zzz", baseUrl: "https://relay.example/v1", contextWindow: 999 }),
				},
				"anthropic-messages": {
					"chat:m3": entry("m", { provider: "bbb", api: "anthropic-messages", baseUrl: "https://other.example" }),
				},
			},
		]);
		// The host of the endpoint decides, even against an earlier provider id.
		expect(
			findKnownModel(index, "m", { baseUrl: "https://relay.example/v1", api: "openai-completions" })?.provider,
		).toBe("zzz");
		// Without a host match the protocol breaks the tie.
		expect(
			findKnownModel(index, "m", { baseUrl: "https://unknown.example", api: "anthropic-messages" })?.provider,
		).toBe("bbb");
		// And with neither, the order is stable rather than file-order.
		expect(
			findKnownModel(index, "m", { baseUrl: "https://unknown.example", api: "google-generative-ai" })?.provider,
		).toBe("aaa");
	});

	it("matches a vendored id by its tail and leaves routing aliases alone", () => {
		const index = indexKnownModels([
			{ "openai-completions": { "chat:vendor/m": entry("vendor/m"), "chat:auto": entry("auto") } },
		]);
		expect(findKnownModel(index, "m", { baseUrl: "https://x", api: "openai-completions" })?.id).toBe("vendor/m");
		expect(findKnownModel(index, "auto", { baseUrl: "https://x", api: "openai-completions" })).toBeUndefined();
		expect(findKnownModel(index, "missing", { baseUrl: "https://x", api: "openai-completions" })).toBeUndefined();
	});
});

describe("what a listed model may keep", () => {
	it("knows chat models from image, speech and video ones", () => {
		expect(isChatModel("qwen3-max")).toBe(true);
		expect(isChatModel("wan2.7-image")).toBe(false);
		expect(isChatModel("wan3.0-video")).toBe(false);
		expect(isChatModel("qwen-audio-3.0-tts-plus")).toBe(false);
		expect(isChatModel("qwen-audio-3.0-asr-flash")).toBe(false);
		expect(isChatModel("text-embedding-v4")).toBe(false);
		// Only capability words filter a name; a vendor family pi's catalog does
		// not describe stays visible rather than risk hiding a chat model.
		expect(isChatModel("seedream-5")).toBe(true);
		// The catalog's own type wins over a name that looks like chat.
		expect(isChatModel("looks-like-chat", { ...entry("x"), type: "image" } as KnownModelSpec)).toBe(false);
	});

	it("fills only what the listing left out and records where it came from", () => {
		const spec = findKnownModel(
			indexKnownModels([{ "openai-completions": { "chat:a": entry("model-a") } }]),
			"model-a",
			{
				baseUrl: "https://api.acme.example/v1",
				api: "openai-completions",
			},
		);
		expect(enrichModel(listed, spec)).toEqual({
			id: "model-a",
			name: "Fancy model-a",
			reasoning: true,
			input: ["text"],
			contextWindow: 200000,
			maxTokens: 32000,
			source: "catalog",
		});
		expect(enrichModel({ ...listed, name: "Mine", contextWindow: 4096, input: ["text", "image"] }, spec)).toMatchObject(
			{ name: "Mine", contextWindow: 4096, maxTokens: 32000, input: ["text", "image"] },
		);
		expect(enrichModel(listed)).toEqual({ ...listed, source: "endpoint" });
	});
});
