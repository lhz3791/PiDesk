/**
 * The model catalog of a provider endpoint: the request that lists its models
 * and the shapes the supported APIs answer with.
 *
 * This is pure URL/JSON work so the main process can drive it over either
 * transport (a local fetch or a command on the remote host) and the tests can
 * feed it recorded answers. Nothing here resolves a key: the caller passes the
 * one it already resolved, and only model metadata ever comes back out.
 */
import type { ModelApi, ProviderCatalogInput, ProviderModelSummary } from "../protocol/types";

export interface CatalogRequest {
	url: string;
	headers: Record<string, string>;
}

/** The version header the Anthropic API requires on every request. */
const ANTHROPIC_VERSION = "2023-06-01";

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

/**
 * The headers a listing request needs under one protocol. The key travels the
 * same way pi sends it, so an endpoint that authenticates chat also
 * authenticates its listing.
 */
function listingHeaders(api: ModelApi, apiKey?: string, authHeader?: boolean): Record<string, string> {
	const headers: Record<string, string> = { Accept: "application/json" };
	if (api === "anthropic-messages") {
		if (apiKey) {
			if (authHeader) headers.Authorization = `Bearer ${apiKey}`;
			else headers["x-api-key"] = apiKey;
		}
		headers["anthropic-version"] = ANTHROPIC_VERSION;
	} else if (api === "google-generative-ai") {
		if (apiKey) headers["x-goog-api-key"] = apiKey;
	} else if (apiKey) {
		headers.Authorization = `Bearer ${apiKey}`;
	}
	return headers;
}

function baseOf(input: ProviderCatalogInput): string {
	return input.baseUrl.trim().replace(/\/+$/, "");
}

/**
 * Where each protocol lists its models, and how the key travels.
 *
 * `catalogUrl` overrides the location: listing is not part of any of these
 * protocols, so an endpoint that serves chat and its catalog under different
 * prefixes is a matter of data, not another branch here.
 */
export function catalogRequest(input: ProviderCatalogInput, apiKey?: string): CatalogRequest {
	const base = baseOf(input);
	const headers = listingHeaders(input.api, apiKey, input.authHeader);
	const explicit = input.catalogUrl?.trim();
	if (explicit) return { url: explicit, headers };
	let url: string;
	switch (input.api) {
		case "anthropic-messages": {
			// The Anthropic SDK appends `/v1` itself, so a base URL may already carry
			// it; asking for a large page keeps the usual listing to one request.
			url = /\/v1$/i.test(base) ? `${base}/models?limit=1000` : `${base}/v1/models?limit=1000`;
			break;
		}
		case "google-generative-ai": {
			// pi's Google base URL includes the version path; a bare host gets the
			// default one. The key travels as a header, not a query parameter.
			const path = base.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
			url = !path || path === "/" ? `${base}/v1beta/models` : `${base}/models`;
			break;
		}
		default:
			url = `${base}/models`;
	}
	return { url, headers };
}

/**
 * Alternative listing locations, tried when the protocol's own path answers
 * 404/405, derived from the base URL alone: many relays keep a plain
 * `/v1/models` at the root even when chat lives under a prefix. No provider is
 * named here; an endpoint whose listing does not follow its base URL is covered
 * by the form's optional models URL instead.
 */
export function catalogFallbacks(input: ProviderCatalogInput, apiKey?: string): CatalogRequest[] {
	// An explicit location is the whole answer: probing others would hide a typo
	// in it behind a working guess.
	if (input.catalogUrl?.trim()) return [];
	const base = baseOf(input);
	const origin = /^https?:\/\/[^/]+/i.exec(base)?.[0];
	if (!origin) return [];
	const requests: CatalogRequest[] = [
		{ url: `${origin}/v1/models`, headers: listingHeaders("openai-completions", apiKey) },
	];
	if (input.api === "anthropic-messages" && !/\/v1$/i.test(base)) {
		requests.push({
			url: `${base}/models`,
			headers: listingHeaders("anthropic-messages", apiKey, input.authHeader),
		});
	}
	const seen = new Set<string>();
	return requests.filter((request) => {
		if (seen.has(request.url)) return false;
		seen.add(request.url);
		return true;
	});
}

/** The entries of a listing, whether it wraps them in `data`, `models` or nothing. */
function entriesOf(body: unknown): unknown[] {
	if (Array.isArray(body)) return body;
	if (!isRecord(body)) return [];
	if (Array.isArray(body.data)) return body.data;
	if (Array.isArray(body.models)) return body.models;
	return [];
}

function includesText(value: unknown, wanted: string): boolean {
	return Array.isArray(value) && value.some((entry) => entry === wanted);
}

/**
 * One listed model as the form needs it.
 *
 * Endpoints disagree on field names (OpenAI, Anthropic and Google each have
 * their own, relays mix them), so every field is read from the spellings that
 * occur in the wild and left out when none is usable. Google names its models
 * `models/<id>`; pi sends the bare id, so the prefix comes off.
 */
function modelOf(entry: unknown): ProviderModelSummary | undefined {
	if (!isRecord(entry)) return undefined;
	const rawId = text(entry.id) ?? text(entry.name);
	if (!rawId) return undefined;
	const id = rawId.replace(/^models\//, "");
	const name = text(entry.display_name) ?? text(entry.displayName) ?? (text(entry.id) ? text(entry.name) : undefined);
	const contextWindow =
		positive(entry.context_window) ??
		positive(entry.context_length) ??
		positive(entry.contextWindow) ??
		positive(entry.inputTokenLimit);
	const maxTokens =
		positive(entry.max_tokens) ??
		positive(entry.max_output_tokens) ??
		positive(entry.maxTokens) ??
		positive(entry.outputTokenLimit);
	const architecture = isRecord(entry.architecture) ? entry.architecture : {};
	const image =
		includesText(architecture.input_modalities, "image") ||
		includesText(entry.input_modalities, "image") ||
		includesText(entry.modalities, "image");
	const reasoning =
		entry.reasoning === true ||
		includesText(entry.supported_parameters, "reasoning") ||
		includesText(entry.supported_parameters, "include_reasoning");
	return {
		id,
		...(name && name !== id ? { name } : {}),
		reasoning,
		input: image ? ["text", "image"] : ["text"],
		...(contextWindow !== undefined ? { contextWindow } : {}),
		...(maxTokens !== undefined ? { maxTokens } : {}),
	};
}

/** The models of one listing page, deduplicated, in the endpoint's order. */
export function parseModelCatalog(body: unknown): ProviderModelSummary[] {
	const seen = new Set<string>();
	const models: ProviderModelSummary[] = [];
	for (const entry of entriesOf(body)) {
		const model = modelOf(entry);
		if (!model || seen.has(model.id)) continue;
		seen.add(model.id);
		models.push(model);
	}
	return models;
}

/** The next page of a paginated listing, when the answer advertises one. */
export function catalogNextUrl(api: ModelApi, body: unknown, currentUrl: string): string | undefined {
	if (!isRecord(body)) return undefined;
	const url = new URL(currentUrl);
	if (api === "anthropic-messages" && body.has_more === true) {
		const last = text(body.last_id);
		if (!last) return undefined;
		url.searchParams.set("after_id", last);
		return url.toString();
	}
	if (api === "google-generative-ai") {
		const token = text(body.nextPageToken);
		if (!token) return undefined;
		url.searchParams.set("pageToken", token);
		return url.toString();
	}
	return undefined;
}

/** A short reason from an error answer, when the endpoint sent one as JSON. */
export function catalogErrorMessage(body: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return undefined;
	}
	if (!isRecord(parsed)) return undefined;
	if (typeof parsed.error === "string") return text(parsed.error);
	if (isRecord(parsed.error)) return text(parsed.error.message);
	return text(parsed.message);
}
