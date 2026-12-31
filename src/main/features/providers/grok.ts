/**
 * Lossless reader/writer for Grok Build CLI custom model providers, custom
 * models, and default model inside `$GROK_HOME/config.toml`
 * (`[model_providers.<id>]`, `[model.<key>]`, `[models].default`).
 */
import type {
	DefaultModel,
	ModelApi,
	ModelProviderConfig,
	ModelProviderInput,
	ModelProviderSummary,
	ProviderModelSummary,
} from "@shared/protocol/types";

import {
	getTable,
	isSafeTomlKey,
	isTomlTable,
	parseCodexToml,
	readCodexConfigText,
	renderTomlTable,
	replaceTableGroup,
	writeCodexConfigText,
	type ParsedCodexToml,
	type TomlTable,
} from "../../platform/codex-toml";
import { grokConfigPath } from "../../platform/grok-config";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DOLLAR_ENV = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/;

function apiOf(backend: unknown): ModelApi {
	if (backend === "responses") return "openai-responses";
	if (backend === "messages") return "anthropic-messages";
	return "openai-completions";
}

function backendOf(api: ModelApi): "chat_completions" | "responses" | "messages" {
	if (api === "openai-responses") return "responses";
	if (api === "anthropic-messages") return "messages";
	if (api === "openai-completions") return "chat_completions";
	throw new Error("Grok Build supports OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages APIs");
}

function providerModelsOf(doc: ParsedCodexToml, providerId: string): Array<[string, TomlTable]> {
	const map = getTable(doc, ["model"]) ?? {};
	return Object.entries(map).filter(
		(entry): entry is [string, TomlTable] => isTomlTable(entry[1]) && entry[1].model_provider === providerId,
	);
}

function parseDefaultModel(doc: ParsedCodexToml): DefaultModel | undefined {
	const modelsTable = getTable(doc, ["models"]);
	const raw = typeof modelsTable?.default === "string" ? modelsTable.default.trim() : "";
	if (!raw) return undefined;
	const modelMap = getTable(doc, ["model"]) ?? {};
	const entry = isTomlTable(modelMap[raw]) ? modelMap[raw] : undefined;
	if (entry && typeof entry.model_provider === "string" && entry.model_provider.trim()) {
		const id = typeof entry.model === "string" && entry.model.trim() ? entry.model.trim() : raw;
		return { provider: entry.model_provider.trim(), id };
	}
	return { provider: "grok", id: raw };
}

function hasCredential(table: TomlTable): boolean {
	if (typeof table.api_key === "string" && table.api_key.trim()) return true;
	if (typeof table.env_key === "string" && table.env_key.trim()) return true;
	if (Array.isArray(table.env_key) && table.env_key.some((v) => typeof v === "string" && v.trim())) return true;
	if (isTomlTable(table.extra_headers)) {
		if (Object.keys(table.extra_headers).some((k) => /^(?:authorization|x-api-key)$/i.test(k))) return true;
	}
	return false;
}

function summarizeProvider(doc: ParsedCodexToml, id: string, table: TomlTable): ModelProviderSummary {
	const modelEntries = providerModelsOf(doc, id);
	const models: ProviderModelSummary[] = modelEntries.map(([key, row]) => {
		const modelId = typeof row.model === "string" && row.model.trim() ? row.model.trim() : key;
		const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : undefined;
		const contextWindow =
			typeof row.context_window === "number" && Number.isFinite(row.context_window) && row.context_window > 0
				? row.context_window
				: undefined;
		const maxTokens =
			typeof row.max_completion_tokens === "number" &&
			Number.isFinite(row.max_completion_tokens) &&
			row.max_completion_tokens > 0
				? row.max_completion_tokens
				: undefined;
		const vision = row.vision !== false;
		const reasoning = row.supports_reasoning_effort !== false;
		return {
			id: modelId,
			...(name ? { name } : {}),
			reasoning,
			input: vision ? ["text", "image"] : ["text"],
			...(contextWindow ? { contextWindow } : {}),
			...(maxTokens ? { maxTokens } : {}),
		};
	});
	const hasKey = hasCredential(table) || modelEntries.some(([, row]) => hasCredential(row));
	const authHeader =
		isTomlTable(table.extra_headers) &&
		Object.keys(table.extra_headers).some((k) => k.toLowerCase() === "authorization");
	return {
		id,
		...(typeof table.name === "string" && table.name.trim() ? { name: table.name.trim() } : {}),
		baseUrl: typeof table.base_url === "string" ? table.base_url : "",
		api: apiOf(table.api_backend),
		authHeader,
		hasKey,
		models,
	};
}

function summarize(path: string, exists: boolean, text: string): ModelProviderConfig {
	const doc = parseCodexToml(text);
	const defaultModel = parseDefaultModel(doc);
	const map = getTable(doc, ["model_providers"]) ?? {};
	const providers = Object.entries(map)
		.filter((entry): entry is [string, TomlTable] => isTomlTable(entry[1]))
		.map(([id, table]) => summarizeProvider(doc, id, table))
		.sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: "base" }));
	return {
		path,
		settingsPath: path,
		exists,
		providers,
		...(defaultModel ? { defaultModel } : {}),
	};
}

function extractKeyFromTable(table: TomlTable): string | undefined {
	if (typeof table.api_key === "string" && table.api_key.trim()) return table.api_key.trim();
	if (typeof table.env_key === "string" && table.env_key.trim()) {
		return process.env[table.env_key.trim()]?.trim() || undefined;
	}
	if (Array.isArray(table.env_key)) {
		for (const item of table.env_key) {
			if (typeof item === "string" && item.trim()) {
				const found = process.env[item.trim()]?.trim();
				if (found) return found;
			}
		}
	}
	if (isTomlTable(table.extra_headers)) {
		for (const [k, v] of Object.entries(table.extra_headers)) {
			if (typeof v !== "string") continue;
			if (k.toLowerCase() === "authorization") return v.replace(/^Bearer\s+/i, "").trim() || undefined;
			if (k.toLowerCase() === "x-api-key") return v.trim() || undefined;
		}
	}
	return undefined;
}

export function readGrokProviderApiKey(providerId: string, path = grokConfigPath()): string | undefined {
	const file = readCodexConfigText(path);
	const doc = parseCodexToml(file.text);
	const table = getTable(doc, ["model_providers", providerId]);
	if (table) {
		const found = extractKeyFromTable(table);
		if (found) return found;
	}
	for (const [, row] of providerModelsOf(doc, providerId)) {
		const found = extractKeyFromTable(row);
		if (found) return found;
	}
	return undefined;
}

export function listGrokProviders(path = grokConfigPath()): ModelProviderConfig {
	const file = readCodexConfigText(path);
	return summarize(path, file.exists, file.text);
}

function writeModelsSection(text: string, doc: ParsedCodexToml, defaultValue: string | null): string {
	const existing = getTable(doc, ["models"]) ?? {};
	const next: TomlTable = { ...existing };
	if (defaultValue === null) delete next.default;
	else next.default = defaultValue;
	const rendered = Object.keys(next).length ? renderTomlTable(["models"], next) : null;
	return replaceTableGroup(text, ["models"], rendered);
}

export function setGrokDefaultModel(model: DefaultModel | null, path = grokConfigPath()): ModelProviderConfig {
	const file = readCodexConfigText(path);
	if (!model && !file.exists) return summarize(path, false, "");
	const doc = parseCodexToml(file.text);
	let defaultKey: string | null = null;
	if (model) {
		const provider = typeof model.provider === "string" ? model.provider.trim() : "";
		const id = typeof model.id === "string" ? model.id.trim() : "";
		if (!provider || !id) throw new Error("A valid default model provider and id are required");
		if (provider === "grok") {
			defaultKey = id;
		} else {
			const match = providerModelsOf(doc, provider).find(([, row]) => row.model === id);
			defaultKey = match ? match[0] : id;
		}
	}
	const updated = writeModelsSection(file.text, doc, defaultKey);
	writeCodexConfigText(path, updated);
	return summarize(path, true, updated);
}

export function saveGrokProvider(input: ModelProviderInput, path = grokConfigPath()): ModelProviderConfig {
	const id = input.id.trim();
	if (!ID.test(id)) throw new Error("Provider id may contain only letters, digits, ., _ and -");
	const baseUrl = input.baseUrl.trim();
	if (!/^https?:\/\//i.test(baseUrl)) throw new Error("A valid http(s) base URL is required");
	const apiBackend = backendOf(input.api);
	if (!Array.isArray(input.models) || input.models.length === 0) {
		throw new Error("At least one model is required");
	}
	const seen = new Set<string>();
	const cleanModels: ProviderModelSummary[] = [];
	for (const m of input.models) {
		const mid = m.id.trim();
		if (!mid) continue;
		if (seen.has(mid)) throw new Error(`Duplicate model id "${mid}"`);
		seen.add(mid);
		if (m.contextWindow !== undefined && (!Number.isFinite(m.contextWindow) || m.contextWindow <= 0)) {
			throw new Error("Context window must be a positive number");
		}
		if (m.maxTokens !== undefined && (!Number.isFinite(m.maxTokens) || m.maxTokens <= 0)) {
			throw new Error("Max tokens must be a positive number");
		}
		cleanModels.push({
			id: mid,
			...(m.name?.trim() ? { name: m.name.trim() } : {}),
			reasoning: Boolean(m.reasoning),
			input: Array.isArray(m.input) && m.input.length ? m.input : ["text"],
			...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
			...(typeof m.maxTokens === "number" ? { maxTokens: m.maxTokens } : {}),
		});
	}
	if (!cleanModels.length) throw new Error("At least one model is required");

	const file = readCodexConfigText(path);
	const doc = parseCodexToml(file.text);
	const providerMap = getTable(doc, ["model_providers"]) ?? {};
	const previousId = input.previousId?.trim();
	if (previousId && (!isSafeTomlKey(previousId) || !Object.hasOwn(providerMap, previousId))) {
		throw new Error(`Unknown provider "${previousId}"`);
	}
	const renamed = previousId && previousId !== id ? previousId : undefined;
	if ((!previousId || renamed) && Object.hasOwn(providerMap, id)) {
		throw new Error(`Provider "${id}" already exists`);
	}
	const priorRaw = previousId && isTomlTable(providerMap[previousId]) ? providerMap[previousId] : undefined;
	const nextProvider: TomlTable = isTomlTable(priorRaw) ? { ...priorRaw } : {};
	nextProvider.base_url = baseUrl;
	nextProvider.api_backend = apiBackend;

	const rawKey = input.apiKey?.trim();
	const envMatch = rawKey ? DOLLAR_ENV.exec(rawKey) : null;
	if (rawKey && input.api === "anthropic-messages" && !input.authHeader && !envMatch) {
		const headers = isTomlTable(nextProvider.extra_headers) ? { ...nextProvider.extra_headers } : {};
		headers["x-api-key"] = rawKey;
		headers["anthropic-version"] ??= "2023-06-01";
		nextProvider.extra_headers = headers;
	}

	const oldModels = previousId ? providerModelsOf(doc, previousId) : [];
	const oldByModelId = new Map(
		oldModels.map(([k, row]) => [typeof row.model === "string" ? row.model : k, [k, row] as const]),
	);
	const existingModelMap = getTable(doc, ["model"]) ?? {};

	let updated = file.text;
	if (renamed) {
		updated = replaceTableGroup(updated, ["model_providers", renamed], null);
	}
	updated = replaceTableGroup(updated, ["model_providers", id], renderTomlTable(["model_providers", id], nextProvider));

	// Remove prior models of this provider that are no longer listed or renamed.
	const keptKeys = new Set<string>();
	for (const m of cleanModels) {
		const prior = oldByModelId.get(m.id);
		const key =
			prior?.[0] ??
			(!Object.hasOwn(existingModelMap, m.id) || existingModelMap[m.id] === prior?.[1] ? m.id : `${id}-${m.id}`);
		keptKeys.add(key);
		const row: TomlTable = prior ? { ...prior[1] } : {};
		row.model = m.id;
		row.model_provider = id;
		if (m.name) row.name = m.name;
		else delete row.name;
		if (m.contextWindow) row.context_window = m.contextWindow;
		else delete row.context_window;
		if (m.maxTokens) row.max_completion_tokens = m.maxTokens;
		else delete row.max_completion_tokens;
		row.vision = m.input.includes("image");
		if (rawKey) {
			if (envMatch) {
				row.env_key = envMatch[1]!;
				delete row.api_key;
			} else if (input.api === "anthropic-messages" && !input.authHeader) {
				delete row.api_key;
				delete row.env_key;
			} else {
				row.api_key = rawKey;
				delete row.env_key;
			}
		}
		updated = replaceTableGroup(updated, ["model", key], renderTomlTable(["model", key], row));
	}
	for (const [oldKey] of oldModels) {
		if (!keptKeys.has(oldKey)) {
			updated = replaceTableGroup(updated, ["model", oldKey], null);
		}
	}
	writeCodexConfigText(path, updated);
	return summarize(path, true, updated);
}

export function deleteGrokProvider(id: string, path = grokConfigPath()): ModelProviderConfig {
	const file = readCodexConfigText(path);
	if (!file.exists) return summarize(path, false, "");
	const doc = parseCodexToml(file.text);
	const map = getTable(doc, ["model_providers"]) ?? {};
	if (!isSafeTomlKey(id) || !Object.hasOwn(map, id)) {
		throw new Error(`Provider "${id}" was not found`);
	}
	const ownedModels = providerModelsOf(doc, id);
	const ownedKeys = new Set(ownedModels.map(([k]) => k));
	let updated = replaceTableGroup(file.text, ["model_providers", id], null);
	for (const [key] of ownedModels) {
		updated = replaceTableGroup(updated, ["model", key], null);
	}
	const currentDefault = getTable(doc, ["models"])?.default;
	if (typeof currentDefault === "string" && ownedKeys.has(currentDefault)) {
		updated = writeModelsSection(updated, parseCodexToml(updated), null);
	}
	writeCodexConfigText(path, updated);
	return summarize(path, true, updated);
}
