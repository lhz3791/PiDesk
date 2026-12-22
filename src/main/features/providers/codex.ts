/**
 * Lossless reader/writer for Codex CLI custom model providers and default model
 * inside `$CODEX_HOME/config.toml` (`[model_providers.<id>]`, `model`,
 * `model_provider`).
 *
 * Codex config.toml does not store a per-provider model list; UI-only saved
 * model metadata lives separately in PiDesk's own config directory so
 * `config.toml` remains 100% compliant with Codex CLI.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { MODEL_APIS } from "@shared/domain/model-providers";
import type {
	DefaultModel,
	ModelApi,
	ModelProviderConfig,
	ModelProviderInput,
	ModelProviderSummary,
	ProviderModelSummary,
} from "@shared/protocol/types";

import { appState } from "../../app/state";
import { writeFileAtomic } from "../../platform/atomic-write";
import {
	codexConfigPath,
	getTable,
	isSafeTomlKey,
	isTomlTable,
	parseCodexToml,
	readCodexConfigText,
	renderTomlTable,
	replaceTableGroup,
	setTopLevelString,
	writeCodexConfigText,
	type TomlTable,
} from "../../platform/codex-toml";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DOLLAR_ENV = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/;

type ModelsCache = Record<string, ProviderModelSummary[]>;

function defaultModelsCachePath(): string {
	if (appState.host?.profile) {
		return join(appState.host.profile, "codex-provider-models.json");
	}
	const xdg = process.env.XDG_CONFIG_HOME?.trim();
	const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config");
	return join(base, "pidesk-desktop", "codex-provider-models.json");
}

function readModelsCache(cachePath: string): ModelsCache {
	if (!existsSync(cachePath)) return {};
	try {
		const raw: unknown = JSON.parse(readFileSync(cachePath, "utf8"));
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
		return raw as ModelsCache;
	} catch {
		return {};
	}
}

function writeModelsCache(cachePath: string, cache: ModelsCache): void {
	writeFileAtomic(cachePath, `${JSON.stringify(cache, null, 2)}\n`, 0o600);
}

function apiOf(wireApi: unknown): ModelApi {
	return wireApi === "chat" ? "openai-completions" : "openai-responses";
}

function wireApiOf(api: ModelApi): "responses" | "chat" {
	return api === "openai-responses" ? "responses" : "chat";
}

function parseDefaultModel(root: TomlTable): DefaultModel | undefined {
	const model = typeof root.model === "string" && root.model.trim() ? root.model.trim() : undefined;
	if (!model) return undefined;
	const provider =
		typeof root.model_provider === "string" && root.model_provider.trim() ? root.model_provider.trim() : "openai";
	return { provider, id: model };
}

function summarizeProvider(
	id: string,
	table: TomlTable,
	cache: ModelsCache,
	defaultModel?: DefaultModel,
): ModelProviderSummary {
	const cached = Array.isArray(cache[id]) ? [...cache[id]!] : [];
	if (defaultModel?.provider === id && !cached.some((m) => m.id === defaultModel.id)) {
		cached.unshift({ id: defaultModel.id, reasoning: true, input: ["text", "image"] });
	}
	const hasHeaderAuth =
		(isTomlTable(table.http_headers) &&
			Object.keys(table.http_headers).some((k) => k.toLowerCase() === "authorization")) ||
		(isTomlTable(table.env_http_headers) &&
			Object.keys(table.env_http_headers).some((k) => k.toLowerCase() === "authorization"));
	const hasKey =
		(typeof table.env_key === "string" && table.env_key.trim().length > 0) ||
		(typeof table.experimental_bearer_token === "string" && table.experimental_bearer_token.trim().length > 0) ||
		hasHeaderAuth;
	return {
		id,
		...(typeof table.name === "string" && table.name.trim() ? { name: table.name.trim() } : {}),
		baseUrl: typeof table.base_url === "string" ? table.base_url : "",
		api: apiOf(table.wire_api),
		authHeader: false,
		hasKey,
		models: cached,
	};
}

function summarize(path: string, exists: boolean, text: string, cachePath: string): ModelProviderConfig {
	const doc = parseCodexToml(text);
	const defaultModel = parseDefaultModel(doc.root);
	const cache = readModelsCache(cachePath);
	const map = getTable(doc, ["model_providers"]) ?? {};
	const providers = Object.entries(map)
		.filter((entry): entry is [string, TomlTable] => isTomlTable(entry[1]))
		.map(([id, table]) => summarizeProvider(id, table, cache, defaultModel))
		.sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: "base" }));
	return {
		path,
		settingsPath: path,
		exists,
		providers,
		...(defaultModel ? { defaultModel } : {}),
	};
}

export function readCodexProviderApiKey(providerId: string, path = codexConfigPath()): string | undefined {
	const file = readCodexConfigText(path);
	const table = getTable(parseCodexToml(file.text), ["model_providers", providerId]);
	if (!table) return undefined;
	if (typeof table.experimental_bearer_token === "string" && table.experimental_bearer_token.trim()) {
		return table.experimental_bearer_token.trim();
	}
	if (typeof table.env_key === "string" && table.env_key.trim()) {
		return process.env[table.env_key.trim()]?.trim() || undefined;
	}
	if (isTomlTable(table.http_headers)) {
		for (const [k, v] of Object.entries(table.http_headers)) {
			if (k.toLowerCase() === "authorization" && typeof v === "string") {
				return v.replace(/^Bearer\s+/i, "").trim() || undefined;
			}
		}
	}
	return undefined;
}

export function listCodexProviders(
	path = codexConfigPath(),
	cachePath = defaultModelsCachePath(),
): ModelProviderConfig {
	const file = readCodexConfigText(path);
	return summarize(path, file.exists, file.text, cachePath);
}

export function setCodexDefaultModel(
	model: DefaultModel | null,
	path = codexConfigPath(),
	cachePath = defaultModelsCachePath(),
): ModelProviderConfig {
	const file = readCodexConfigText(path);
	if (!model && !file.exists) return summarize(path, false, "", cachePath);
	let updated = file.text;
	if (!model) {
		updated = setTopLevelString(updated, "model", null);
		updated = setTopLevelString(updated, "model_provider", null);
	} else {
		const provider = typeof model.provider === "string" ? model.provider.trim() : "";
		const id = typeof model.id === "string" ? model.id.trim() : "";
		if (!provider || !id) throw new Error("A valid default model provider and id are required");
		updated = setTopLevelString(updated, "model", id);
		updated = setTopLevelString(updated, "model_provider", provider === "openai" ? null : provider);
	}
	writeCodexConfigText(path, updated);
	return summarize(path, true, updated, cachePath);
}

export function saveCodexProvider(
	input: ModelProviderInput,
	path = codexConfigPath(),
	cachePath = defaultModelsCachePath(),
): ModelProviderConfig {
	const id = input.id.trim();
	if (!ID.test(id)) throw new Error("Provider id may contain only letters, digits, ., _ and -");
	const baseUrl = input.baseUrl.trim();
	if (!/^https?:\/\//i.test(baseUrl)) throw new Error("A valid http(s) base URL is required");
	if (!MODEL_APIS.includes(input.api)) throw new Error("Unsupported API protocol");
	if (!Array.isArray(input.models) || input.models.length === 0) {
		throw new Error("At least one model is required");
	}
	const seenModels = new Set<string>();
	const cleanModels: ProviderModelSummary[] = [];
	for (const m of input.models) {
		const mid = m.id.trim();
		if (!mid) continue;
		if (seenModels.has(mid)) throw new Error(`Duplicate model id "${mid}"`);
		seenModels.add(mid);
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
	const map = getTable(doc, ["model_providers"]) ?? {};
	const previousId = input.previousId?.trim();
	if (previousId && (!isSafeTomlKey(previousId) || !Object.hasOwn(map, previousId))) {
		throw new Error(`Unknown provider "${previousId}"`);
	}
	const renamed = previousId && previousId !== id ? previousId : undefined;
	if ((!previousId || renamed) && Object.hasOwn(map, id)) {
		throw new Error(`Provider "${id}" already exists`);
	}
	const priorRaw = previousId && isTomlTable(map[previousId]) ? map[previousId] : undefined;
	const next: TomlTable = isTomlTable(priorRaw) ? { ...priorRaw } : {};

	if (input.name?.trim()) next.name = input.name.trim();
	else if (!next.name) next.name = id;
	next.base_url = baseUrl;
	next.wire_api = wireApiOf(input.api);

	const rawKey = input.apiKey?.trim();
	if (rawKey) {
		const envMatch = DOLLAR_ENV.exec(rawKey);
		if (envMatch) {
			next.env_key = envMatch[1]!;
			delete next.experimental_bearer_token;
		} else {
			next.experimental_bearer_token = rawKey;
			delete next.env_key;
		}
		if (isTomlTable(next.http_headers)) {
			const headers = Object.fromEntries(
				Object.entries(next.http_headers).filter(([k]) => k.toLowerCase() !== "authorization"),
			);
			if (Object.keys(headers).length) next.http_headers = headers;
			else delete next.http_headers;
		}
	}

	let updated = file.text;
	if (renamed) {
		updated = replaceTableGroup(updated, ["model_providers", renamed], null);
		if (doc.root.model_provider === renamed) {
			updated = setTopLevelString(updated, "model_provider", id);
		}
	}
	updated = replaceTableGroup(updated, ["model_providers", id], renderTomlTable(["model_providers", id], next));
	writeCodexConfigText(path, updated);

	const cache = readModelsCache(cachePath);
	if (renamed) delete cache[renamed];
	cache[id] = cleanModels;
	writeModelsCache(cachePath, cache);
	return summarize(path, true, updated, cachePath);
}

export function deleteCodexProvider(
	id: string,
	path = codexConfigPath(),
	cachePath = defaultModelsCachePath(),
): ModelProviderConfig {
	const file = readCodexConfigText(path);
	if (!file.exists) return summarize(path, false, "", cachePath);
	const doc = parseCodexToml(file.text);
	const map = getTable(doc, ["model_providers"]) ?? {};
	if (!isSafeTomlKey(id) || !Object.hasOwn(map, id)) {
		throw new Error(`Provider "${id}" was not found`);
	}
	let updated = replaceTableGroup(file.text, ["model_providers", id], null);
	if (doc.root.model_provider === id) {
		updated = setTopLevelString(updated, "model_provider", null);
		updated = setTopLevelString(updated, "model", null);
	}
	writeCodexConfigText(path, updated);
	const cache = readModelsCache(cachePath);
	if (Object.hasOwn(cache, id)) {
		delete cache[id];
		writeModelsCache(cachePath, cache);
	}
	return summarize(path, true, updated, cachePath);
}
