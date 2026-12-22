/**
 * pi's user-level `models.json`, kept as the JSON pi itself reads.
 *
 * Only the fields the settings form edits are modelled; everything else in each
 * provider (`cost`, `compat`, `thinkingLevelMap`, `modelOverrides`, …) stays in
 * the document and is written back untouched. It lives in `shared/domain`
 * because the main process writes it and the renderer describes it in its own
 * language, and because validating the file is pure JSON work with no host
 * access in it.
 */
import type {
	ModelApi,
	ModelProviderConfig,
	ModelProviderInput,
	ModelProviderSummary,
	ProviderModelInput,
	ProviderModelSummary,
} from "../protocol/types";

/** pi's user-level model file, relative to the agent data directory. */
export const MODELS_FILE = "models.json";
/** pi's credential store; an API key from the form is kept here, never in `models.json`. */
export const AUTH_FILE = "auth.json";

/** A provider key becomes part of the model id, so it stays a plain identifier. */
const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_ID_LENGTH = 64;
/**
 * pi resolves `$NAME` and `!command` inside `apiKey` and header values. A key
 * that starts with either is an instruction, not a secret.
 */
const CONFIG_VALUE = /^[$!]/;

export const MODEL_APIS: readonly ModelApi[] = [
	"openai-completions",
	"openai-responses",
	"anthropic-messages",
	"google-generative-ai",
];

type RawEntry = Record<string, unknown>;

/** A parsed `models.json` with the raw document kept for round-tripping. */
export interface ModelsDocument {
	path: string;
	exists: boolean;
	raw: RawEntry;
}

function isRecord(value: unknown): value is RawEntry {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed || undefined;
}

function numberValue(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function providersOf(raw: RawEntry): RawEntry {
	const providers = raw.providers;
	if (providers === undefined) return {};
	if (!isRecord(providers)) throw new Error("providers in models.json must be an object");
	return providers;
}

function apiOf(value: unknown): ModelApi | undefined {
	return MODEL_APIS.find((api) => api === value);
}

function inputOf(value: unknown): string[] {
	if (!Array.isArray(value)) return ["text"];
	const entries = value.filter((entry): entry is string => entry === "text" || entry === "image");
	return entries.length ? entries : ["text"];
}

/**
 * The `models.json` half of the provider screen. The settings file beside it
 * contributes the saved default, which only the host knows how to read.
 */
export type ModelsView = Pick<ModelProviderConfig, "path" | "exists" | "providers">;

/** One provider as the settings list and form need it. */
function summarizeProvider(id: string, value: unknown): ModelProviderSummary {
	const entry = isRecord(value) ? value : {};
	const models = Array.isArray(entry.models) ? entry.models.filter(isRecord) : [];
	return {
		id,
		...(text(entry.name) ? { name: text(entry.name)! } : {}),
		baseUrl: text(entry.baseUrl) ?? "",
		// An entry without an `api` inherits the built-in provider's protocol, which
		// a new custom provider has none of; the form shows the most common one.
		api: apiOf(entry.api) ?? "openai-completions",
		authHeader: entry.authHeader === true,
		hasKey: false,
		models: models.map((model): ProviderModelSummary => {
			const spec: ProviderModelSummary = {
				id: text(model.id) ?? "",
				reasoning: model.reasoning === true,
				input: inputOf(model.input),
			};
			const name = text(model.name);
			const contextWindow = numberValue(model.contextWindow);
			const maxTokens = numberValue(model.maxTokens);
			return {
				...spec,
				...(name ? { name } : {}),
				...(contextWindow !== undefined ? { contextWindow } : {}),
				...(maxTokens !== undefined ? { maxTokens } : {}),
			};
		}),
	};
}

/** The renderer view of a document; the raw entry never crosses IPC. */
export function summarizeModelsDocument(document: ModelsDocument): ModelsView {
	const providers = Object.entries(providersOf(document.raw))
		.filter(([, value]) => isRecord(value))
		.map(([id, value]) => summarizeProvider(id, value))
		.sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: "base" }));
	return { path: document.path, exists: document.exists, providers };
}

/**
 * Adds pi's schema marker to a document the app created, so an editor inside the
 * file validates it. An existing `$schema` is the user's own choice and stays.
 */
export function withSchema(raw: RawEntry): RawEntry {
	if (typeof raw.$schema === "string") return raw;
	return { $schema: "https://pi.dev/schemas/models.schema.json", ...raw };
}

/** Parses the bytes of a `models.json`; a corrupt file is reported, never replaced. */
export function parseModelsDocument(path: string, source: string, exists = true): ModelsDocument {
	if (!exists) return { path, exists: false, raw: { providers: {} } };
	if (!source.trim()) throw new Error(`${path} is empty`);
	let parsed: unknown;
	try {
		// pi accepts JSON with comments in this file, and strips a BOM first.
		parsed = JSON.parse(stripJsonComments(source.replace(/^\uFEFF/, "")));
	} catch {
		throw new Error(`${path} is not valid JSON`);
	}
	if (!isRecord(parsed)) throw new Error(`${path} must contain a JSON object`);
	const raw: RawEntry = { ...parsed };
	// Validate the shape now so a corrupt file is reported by the list instead of
	// failing halfway through an edit.
	providersOf(raw);
	return { path, exists: true, raw };
}

/**
 * Strips what `JSON.parse` rejects but pi's own reader accepts: line comments,
 * block comments and a trailing comma before `}` or `]`. Block comments are
 * folded out first because a `//` inside one is still a comment, not a marker
 * the line scanner should stop at.
 */
export function stripJsonComments(source: string): string {
	const noBlocks = source.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\//g, (match) =>
		match.startsWith('"') ? match : "",
	);
	return noBlocks
		.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (match) => (match.startsWith('"') ? match : ""))
		.replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail?: string) => tail ?? match);
}

export function serializeModelsDocument(raw: RawEntry): string {
	return `${JSON.stringify(raw, null, 2)}\n`;
}

function assertProviderId(id: string): void {
	if (!PROVIDER_ID.test(id) || id.length > MAX_ID_LENGTH) {
		throw new Error("Provider ids may contain only letters, digits, ., _ and -");
	}
}

/** A positive number field, or nothing when the form left it blank. */
function positive(value: unknown, label: string): number | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric) || numeric <= 0) throw new Error(`${label} must be a positive number`);
	return numeric;
}

/** Keeps fields from the incoming model that the form does not edit (`cost`, `compat`). */
function mergeModel(current: unknown, input: ProviderModelInput): RawEntry {
	const entry: RawEntry = isRecord(current) ? { ...current } : {};
	const id = text(input.id);
	if (!id) throw new Error("Every model needs an id");
	entry.id = id;
	const name = text(input.name);
	if (name) entry.name = name;
	else delete entry.name;
	entry.reasoning = input.reasoning === true;
	const modalities = inputOf(input.input);
	if (modalities.length === 1 && modalities[0] === "text") delete entry.input;
	else entry.input = modalities;
	const contextWindow = positive(input.contextWindow, "Context window");
	const maxTokens = positive(input.maxTokens, "Max output tokens");
	if (contextWindow !== undefined) entry.contextWindow = contextWindow;
	else delete entry.contextWindow;
	if (maxTokens !== undefined) entry.maxTokens = maxTokens;
	else delete entry.maxTokens;
	return entry;
}

function mergeModels(current: unknown, inputs: ProviderModelInput[]): RawEntry[] {
	const existing = Array.isArray(current) ? current.filter(isRecord) : [];
	const byId = new Map<string, RawEntry>();
	for (const entry of existing) {
		const id = text(entry.id);
		if (id) byId.set(id, entry);
	}
	const seen = new Set<string>();
	return inputs.map((input) => {
		const id = text(input.id);
		if (id && seen.has(id)) throw new Error(`Duplicate model id: ${id}`);
		if (id) seen.add(id);
		return mergeModel(id ? byId.get(id) : undefined, input);
	});
}

/**
 * Applies the form's fields to one provider entry, preserving everything it did
 * not edit. A rename moves the key; the old key is removed only after the new
 * entry is known to be valid.
 *
 * A literal key is never written into `models.json`: that file gets backed up,
 * synced and shared far more casually than the credential store, and pi reads
 * the credential first anyway. The caller gets it back as `plainKey` and stores
 * it in `auth.json`. An `$NAME` or `!command` value does belong in the document,
 * where pi resolves it per request; the caller gets it back as `configKey`
 * because the stored credential it replaces is now dead.
 */
export function applyModelProvider(
	document: ModelsDocument,
	input: ModelProviderInput,
): { document: ModelsDocument; plainKey?: string; configKey?: string } {
	if (!input || typeof input !== "object" || typeof input.id !== "string") {
		throw new Error("Invalid model provider");
	}
	const id = input.id.trim();
	assertProviderId(id);
	const previous = input.previousId?.trim();
	const providers = { ...providersOf(document.raw) };
	const current = previous ? providers[previous] : providers[id];
	if (previous && !isRecord(current)) throw new Error(`Unknown model provider: ${previous}`);
	// Without a `previousId` the id must be free, and with one only a *different*
	// entry may hold the new id; re-saving the entry under its own id is an edit.
	if (Object.keys(providers).some((key) => key !== previous && key === id)) {
		throw new Error(`A model provider named "${id}" already exists`);
	}

	const baseUrl = text(input.baseUrl);
	if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
		throw new Error("Enter an http:// or https:// base URL for a model provider");
	}
	const api = apiOf(input.api);
	if (!api) throw new Error("Choose one of the supported API protocols");
	const models = mergeModels(isRecord(current) ? current.models : undefined, input.models ?? []);
	if (!models.length) throw new Error("Add at least one model to this provider");

	const entry: RawEntry = isRecord(current) ? { ...current } : {};
	entry.baseUrl = baseUrl;
	entry.api = api;
	const name = text(input.name);
	if (name) entry.name = name;
	else delete entry.name;
	if (input.authHeader === true) entry.authHeader = true;
	else delete entry.authHeader;
	entry.models = models;

	const key = text(input.apiKey);
	const plainKey = key && !CONFIG_VALUE.test(key) ? key : undefined;
	const configKey = key && CONFIG_VALUE.test(key) ? key : undefined;
	if (plainKey) delete entry.apiKey;
	else if (configKey) entry.apiKey = configKey;

	if (previous && previous !== id) delete providers[previous];
	providers[id] = entry;
	const next: ModelsDocument = { ...document, exists: true, raw: { ...document.raw, providers } };
	return { document: next, ...(plainKey ? { plainKey } : {}), ...(configKey ? { configKey } : {}) };
}

/** Removes a provider; the file itself stays so pi keeps reading an empty list. */
export function removeModelProvider(document: ModelsDocument, id: string): ModelsDocument {
	const providers = { ...providersOf(document.raw) };
	if (!(id in providers)) throw new Error(`Unknown model provider: ${id}`);
	delete providers[id];
	return { ...document, exists: true, raw: { ...document.raw, providers } };
}
