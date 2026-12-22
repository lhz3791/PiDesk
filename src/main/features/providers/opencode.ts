/**
 * Lossless reader/writer for OpenCode's custom model providers and default model
 * inside `$XDG_CONFIG_HOME/opencode/opencode.json` (preserving `$schema`, `mcp`,
 * and all unknown keys).
 */
import { MODEL_APIS } from "@shared/domain/model-providers";
import type {
	DefaultModel,
	ModelApi,
	ModelProviderConfig,
	ModelProviderInput,
	ModelProviderSummary,
	ProviderModelSummary,
} from "@shared/protocol/types";

import {
	isPlainRecord as isRecord,
	opencodeConfigPath,
	readOpenCodeAuth,
	readOpenCodeConfig as readRaw,
	storedOpenCodeAuthKey,
	writeOpenCodeConfig as writeRaw,
	type RawObject,
} from "../../platform/opencode-config";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_REF = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;
const FILE_REF = /^\{file:.+\}$/;
const DOLLAR_ENV = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/;

export { opencodeConfigPath };

function providersMap(raw: RawObject): RawObject {
	const providers = raw.provider;
	if (providers === undefined) return {};
	if (!isRecord(providers)) throw new Error("provider in opencode.json must be an object");
	return providers;
}

function npmToApi(npm: unknown, providerId: string): ModelApi {
	if (typeof npm === "string") {
		if (npm.includes("anthropic")) return "anthropic-messages";
		if (npm.includes("google")) return "google-generative-ai";
		if (npm === "@ai-sdk/openai") return "openai-responses";
		return "openai-completions";
	}
	if (providerId.includes("anthropic")) return "anthropic-messages";
	if (providerId.includes("google") || providerId.includes("gemini")) return "google-generative-ai";
	return "openai-completions";
}

function apiToNpm(api: ModelApi): string {
	switch (api) {
		case "anthropic-messages":
			return "@ai-sdk/anthropic";
		case "google-generative-ai":
			return "@ai-sdk/google";
		case "openai-responses":
			return "@ai-sdk/openai";
		default:
			return "@ai-sdk/openai-compatible";
	}
}

function parseDefaultModel(value: unknown): DefaultModel | undefined {
	if (typeof value !== "string") return undefined;
	const slash = value.indexOf("/");
	if (slash <= 0 || slash === value.length - 1) return undefined;
	return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}

function summarizeModel(id: string, value: unknown): ProviderModelSummary {
	const entry = isRecord(value) ? value : {};
	const limit = isRecord(entry.limit) ? entry.limit : {};
	const modalities = isRecord(entry.modalities) ? entry.modalities : {};
	const inputList = Array.isArray(modalities.input)
		? modalities.input.filter((item): item is string => typeof item === "string")
		: ["text"];
	const contextWindow = typeof limit.context === "number" && Number.isFinite(limit.context) ? limit.context : undefined;
	const maxTokens = typeof limit.output === "number" && Number.isFinite(limit.output) ? limit.output : undefined;
	return {
		id,
		...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name.trim() } : {}),
		reasoning: entry.reasoning === true,
		input: inputList.length ? inputList : ["text"],
		...(contextWindow !== undefined ? { contextWindow } : {}),
		...(maxTokens !== undefined ? { maxTokens } : {}),
	};
}

function summarizeProvider(id: string, value: unknown, auth: RawObject): ModelProviderSummary {
	const entry = isRecord(value) ? value : {};
	const options = isRecord(entry.options) ? entry.options : {};
	const modelsRaw = isRecord(entry.models) ? entry.models : {};
	const models = Object.entries(modelsRaw).map(([modelId, modelValue]) => summarizeModel(modelId, modelValue));
	const hasConfiguredKey = typeof options.apiKey === "string" && options.apiKey.trim().length > 0;
	const hasAuthKey = storedOpenCodeAuthKey(id, auth) !== undefined;
	return {
		id,
		...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name.trim() } : {}),
		baseUrl: typeof options.baseURL === "string" ? options.baseURL : "",
		api: npmToApi(entry.npm, id),
		authHeader: options.authHeader === true,
		hasKey: hasConfiguredKey || hasAuthKey,
		models,
	};
}

function summarize(path: string, exists: boolean, raw: RawObject): ModelProviderConfig {
	const auth = readOpenCodeAuth();
	const providers = Object.entries(providersMap(raw))
		.filter(([, value]) => isRecord(value))
		.map(([id, value]) => summarizeProvider(id, value, auth))
		.sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: "base" }));
	const defaultModel = parseDefaultModel(raw.model);
	return {
		path,
		settingsPath: path,
		exists,
		providers,
		...(defaultModel ? { defaultModel } : {}),
	};
}

function encodeApiKey(rawKey: string): string {
	const trimmed = rawKey.trim();
	const match = DOLLAR_ENV.exec(trimmed);
	return match ? `{env:${match[1]}}` : trimmed;
}

export function readOpenCodeProviderApiKey(providerId: string, path = opencodeConfigPath()): string | undefined {
	const doc = readRaw(path);
	const map = providersMap(doc.raw);
	const entry = Object.hasOwn(map, providerId) ? map[providerId] : undefined;
	if (isRecord(entry) && isRecord(entry.options)) {
		const rawKey = entry.options.apiKey;
		if (typeof rawKey === "string" && rawKey.trim()) {
			const trimmed = rawKey.trim();
			const envMatch = ENV_REF.exec(trimmed);
			if (envMatch) return process.env[envMatch[1]!]?.trim() || undefined;
			if (FILE_REF.test(trimmed)) return undefined;
			return trimmed;
		}
	}
	return storedOpenCodeAuthKey(providerId);
}

export function listOpenCodeProviders(path = opencodeConfigPath()): ModelProviderConfig {
	const doc = readRaw(path);
	return summarize(path, doc.exists, doc.raw);
}

export function setOpenCodeDefaultModel(model: DefaultModel | null, path = opencodeConfigPath()): ModelProviderConfig {
	const doc = readRaw(path);
	if (!model && !doc.exists) return summarize(path, false, doc.raw);
	const raw: RawObject = { ...doc.raw };
	if (model) {
		const provider = typeof model.provider === "string" ? model.provider.trim() : "";
		const id = typeof model.id === "string" ? model.id.trim() : "";
		if (!provider || !id || provider.includes("/")) {
			throw new Error("A valid default model provider and id are required");
		}
		raw.model = `${provider}/${id}`;
	} else {
		delete raw.model;
	}
	writeRaw(path, raw);
	return summarize(path, true, raw);
}

export function saveOpenCodeProvider(input: ModelProviderInput, path = opencodeConfigPath()): ModelProviderConfig {
	const id = input.id.trim();
	if (!ID.test(id)) throw new Error("Provider id may contain only letters, digits, ., _ and -");
	const baseUrl = input.baseUrl.trim();
	if (!/^https?:\/\//i.test(baseUrl)) throw new Error("A valid http(s) base URL is required");
	if (!MODEL_APIS.includes(input.api)) throw new Error("Unsupported API protocol");
	if (!Array.isArray(input.models) || input.models.length === 0) {
		throw new Error("At least one model is required");
	}

	const doc = readRaw(path);
	const providers: RawObject = { ...providersMap(doc.raw) };
	const previousId = input.previousId?.trim();
	if (previousId && !Object.hasOwn(providers, previousId)) {
		throw new Error(`Unknown provider "${previousId}"`);
	}
	const renamed = previousId && previousId !== id ? previousId : undefined;
	if ((!previousId || renamed) && Object.hasOwn(providers, id)) {
		throw new Error(`Provider "${id}" already exists`);
	}

	const prior = previousId && isRecord(providers[previousId]) ? providers[previousId] : {};
	const priorOptions = isRecord(prior.options) ? prior.options : {};
	const nextOptions: RawObject = { ...priorOptions, baseURL: baseUrl };
	if (input.authHeader !== undefined) {
		if (input.authHeader) nextOptions.authHeader = true;
		else delete nextOptions.authHeader;
	}
	if (input.apiKey && input.apiKey.trim()) {
		nextOptions.apiKey = encodeApiKey(input.apiKey);
	}

	const priorModels = isRecord(prior.models) ? prior.models : {};
	const nextModels: RawObject = {};
	for (const model of input.models) {
		const modelId = model.id.trim();
		if (!modelId) continue;
		if (Object.hasOwn(nextModels, modelId)) throw new Error(`Duplicate model id "${modelId}"`);
		if (model.contextWindow !== undefined && (!Number.isFinite(model.contextWindow) || model.contextWindow <= 0)) {
			throw new Error("Context window must be a positive number");
		}
		if (model.maxTokens !== undefined && (!Number.isFinite(model.maxTokens) || model.maxTokens <= 0)) {
			throw new Error("Max tokens must be a positive number");
		}
		const existingModel =
			Object.hasOwn(priorModels, modelId) && isRecord(priorModels[modelId]) ? priorModels[modelId] : {};
		const entry: RawObject = { ...existingModel };
		if (model.name?.trim()) entry.name = model.name.trim();
		else delete entry.name;
		if (model.reasoning) entry.reasoning = true;
		else delete entry.reasoning;
		const limit: RawObject = isRecord(existingModel.limit) ? { ...existingModel.limit } : {};
		if (typeof model.contextWindow === "number") limit.context = model.contextWindow;
		else delete limit.context;
		if (typeof model.maxTokens === "number") limit.output = model.maxTokens;
		else delete limit.output;
		if (Object.keys(limit).length) entry.limit = limit;
		else delete entry.limit;
		if (Array.isArray(model.input) && model.input.length) {
			const modalities = isRecord(existingModel.modalities) ? { ...existingModel.modalities } : {};
			modalities.input = model.input;
			entry.modalities = modalities;
		}
		nextModels[modelId] = entry;
	}
	if (Object.keys(nextModels).length === 0) throw new Error("At least one model is required");

	const nextEntry: RawObject = {
		...prior,
		npm: apiToNpm(input.api),
		options: nextOptions,
		models: nextModels,
	};
	if (input.name?.trim()) nextEntry.name = input.name.trim();
	else delete nextEntry.name;

	if (renamed) delete providers[renamed];
	providers[id] = nextEntry;

	const raw: RawObject = { ...doc.raw, provider: providers };
	const currentDefault = parseDefaultModel(raw.model);
	if (renamed && currentDefault?.provider === renamed) {
		raw.model = `${id}/${currentDefault.id}`;
	}
	writeRaw(path, raw);
	return summarize(path, true, raw);
}

export function deleteOpenCodeProvider(id: string, path = opencodeConfigPath()): ModelProviderConfig {
	const doc = readRaw(path);
	if (!doc.exists) return summarize(path, false, doc.raw);
	const providers: RawObject = { ...providersMap(doc.raw) };
	if (!Object.hasOwn(providers, id)) throw new Error(`Provider "${id}" was not found`);
	delete providers[id];
	const raw: RawObject = { ...doc.raw, provider: providers };
	const currentDefault = parseDefaultModel(raw.model);
	if (currentDefault?.provider === id) delete raw.model;
	writeRaw(path, raw);
	return summarize(path, true, raw);
}
