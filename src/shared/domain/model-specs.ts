/**
 * What pi already knows about a model, used to complete a bare listing.
 *
 * Most OpenAI-compatible endpoints answer `/models` with ids and nothing else,
 * so a fetched row would reach `models.json` without a context window or a
 * thinking flag and pi would fall back to its defaults. pi ships a catalog of
 * the models it supports (the same data its built-in providers use); matching a
 * listed id against it gives the real numbers instead of a guess.
 *
 * Only protocol-neutral facts travel: a name, the token limits, thinking and
 * image support. The catalog's `compat`/`thinkingLevelMap` belong to the API
 * they were written for and would be wrong on a provider speaking another one.
 *
 * This module is pure — the main process reads pi's files and hands the parsed
 * documents over — so the matching rules are testable without a pi install.
 */
import type { ProviderModelSummary } from "../protocol/types";

/** One entry of pi's catalog, reduced to the facts a provider entry can carry. */
export interface KnownModelSpec {
	id: string;
	provider: string;
	baseUrl: string;
	api: string;
	/** `chat`, `image` or `classifier`; only chat models belong in the picker. */
	type: string;
	name?: string;
	reasoning?: boolean;
	input?: string[];
	contextWindow?: number;
	maxTokens?: number;
}

/** Listed ids that mean "whatever the service picks", not a model of their own. */
const GENERIC_IDS = new Set(["auto", "default", "router", "latest", "fast", "smart"]);

/**
 * Name markers of models that cannot hold a conversation. A listing mixes them
 * in freely (image, speech and video generators sit next to the chat models),
 * and a row for one of them would only ever fail in the picker.
 *
 * Only capability words belong here. Vendor model families are pi's catalog's
 * job, where `type` is authoritative; naming them would age out and could hide
 * a chat model a service adds under a similar name later.
 */
const NON_CHAT =
	/(^|[-_./])(image|images|video|tts|asr|speech|realtime|embedding|embeddings|rerank|reranker|moderation)([-_./]|$)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed || undefined;
}

function positive(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** The key a model is filed under: case, `models/` prefixes and dates aside. */
export function normalizeModelId(id: string): string {
	return id
		.trim()
		.toLowerCase()
		.replace(/^models\//, "")
		.replace(/-latest$/, "")
		.replace(/-\d{4}-\d{2}-\d{2}$/, "")
		.replace(/-\d{8}$/, "");
}

export function readKnownModelSpec(value: unknown): KnownModelSpec | undefined {
	if (!isRecord(value)) return undefined;
	const id = text(value.id);
	if (!id) return undefined;
	const input = Array.isArray(value.input)
		? value.input.filter((entry): entry is string => typeof entry === "string")
		: undefined;
	const name = text(value.name);
	const contextWindow = positive(value.contextWindow);
	const maxTokens = positive(value.maxTokens);
	return {
		id,
		provider: text(value.provider) ?? "",
		baseUrl: text(value.baseUrl) ?? "",
		api: text(value.api) ?? "",
		type: text(value.type) ?? "chat",
		...(name ? { name } : {}),
		...(value.reasoning === true ? { reasoning: true } : {}),
		...(input?.length ? { input } : {}),
		...(contextWindow !== undefined ? { contextWindow } : {}),
		...(maxTokens !== undefined ? { maxTokens } : {}),
	};
}

/** Every model of pi's catalogs, by normalized id; one id can have many entries. */
export type KnownModelIndex = Map<string, KnownModelSpec[]>;

/**
 * Indexes pi's catalog documents (`{ <api>: { "chat:<id>": {…} } }`).
 *
 * A vendored id (`anthropic/claude-…`) is filed under its tail as well, because
 * relays list the same model either way. A malformed document is skipped rather
 * than thrown: the catalog is a bonus on top of a listing that already
 * succeeded, not a reason to fail the fetch.
 */
export function indexKnownModels(documents: readonly unknown[]): KnownModelIndex {
	const index: KnownModelIndex = new Map();
	const file = (key: string, spec: KnownModelSpec): void => {
		const bucket = index.get(key);
		if (bucket) {
			if (!bucket.includes(spec)) bucket.push(spec);
		} else index.set(key, [spec]);
	};
	for (const document of documents) {
		if (!isRecord(document)) continue;
		for (const group of Object.values(document)) {
			if (!isRecord(group)) continue;
			for (const value of Object.values(group)) {
				const spec = readKnownModelSpec(value);
				if (!spec) continue;
				const key = normalizeModelId(spec.id);
				file(key, spec);
				if (key.includes("/")) file(key.slice(key.lastIndexOf("/") + 1), spec);
			}
		}
	}
	return index;
}

function hostOf(url: string): string {
	return /^https?:\/\/([^/]+)/i.exec(url)?.[1]?.toLowerCase() ?? "";
}

/**
 * The entry that describes this endpoint's model best.
 *
 * The same id is sold by many services with different limits, so the provider
 * behind the endpoint wins, then the protocol the form chose, then a chat entry
 * over an image one. What is left is ordered by provider id so the answer does
 * not depend on the order the files were read in.
 */
export function findKnownModel(
	index: KnownModelIndex,
	id: string,
	endpoint: { baseUrl: string; api: string },
): KnownModelSpec | undefined {
	const normalized = normalizeModelId(id);
	if (GENERIC_IDS.has(normalized)) return undefined;
	// A relay may list `claude-…` where the catalog files it under `anthropic/claude-…`.
	const tail = normalized.includes("/") ? normalized.slice(normalized.lastIndexOf("/") + 1) : undefined;
	const candidates = [...(index.get(normalized) ?? []), ...(tail ? (index.get(tail) ?? []) : [])];
	if (!candidates.length) return undefined;
	const host = hostOf(endpoint.baseUrl);
	const score = (spec: KnownModelSpec): number =>
		(host && hostOf(spec.baseUrl) === host ? 4 : 0) +
		(spec.api === endpoint.api ? 2 : 0) +
		(spec.type === "chat" ? 1 : 0);
	return [...candidates].sort(
		(a, b) => score(b) - score(a) || a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id),
	)[0];
}

/** Whether a listed model can hold a conversation, as far as either source knows. */
export function isChatModel(id: string, spec?: KnownModelSpec): boolean {
	if (spec) return spec.type === "chat";
	return !NON_CHAT.test(id);
}

/**
 * Completes a listed model with what the catalog knows.
 *
 * The endpoint's own answer always wins — it is the authority on what it serves
 * — and the catalog only fills what the listing left out. `source` records which
 * of the two described the row, so the form can say so instead of presenting a
 * filled-in number as the endpoint's word.
 */
export function enrichModel(model: ProviderModelSummary, spec?: KnownModelSpec): ProviderModelSummary {
	if (!spec) return { ...model, source: "endpoint" };
	const name = model.name ?? spec.name;
	const contextWindow = model.contextWindow ?? spec.contextWindow;
	const maxTokens = model.maxTokens ?? spec.maxTokens;
	const image = model.input.includes("image") || spec.input?.includes("image") === true;
	return {
		id: model.id,
		...(name ? { name } : {}),
		reasoning: model.reasoning || spec.reasoning === true,
		input: image ? ["text", "image"] : ["text"],
		...(contextWindow !== undefined ? { contextWindow } : {}),
		...(maxTokens !== undefined ? { maxTokens } : {}),
		source: "catalog",
	};
}
