/**
 * pi's user-level `settings.json`, kept as the JSON pi itself reads.
 *
 * Only the default model the provider screen writes and the scoped-model
 * patterns its pickers use are modelled: `defaultProvider`/`defaultModel`
 * choose what a new session starts with, while `enabledModels` defines the
 * scoped tab and Ctrl+P cycle. Everything else in the file
 * (compaction, retry, theme, packages, …) stays in the document and is written
 * back untouched.
 *
 * pi merges only the fields it changed itself when it saves, so a default
 * written here survives a running agent's own writes. Unlike `models.json`, this
 * file is strict JSON: pi parses it with `JSON.parse` after stripping a BOM.
 */
import type { DefaultModel } from "../protocol/types";
import { needsScopeEntry, scopeModelKey } from "./model-scope";

/** pi's user-level settings file, relative to the agent data directory. */
export const AGENT_SETTINGS_FILE = "settings.json";

type RawEntry = Record<string, unknown>;

/** A parsed `settings.json` with the raw document kept for round-tripping. */
export interface AgentSettingsDocument {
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

/** Parses the bytes of a `settings.json`; a corrupt file is reported, never replaced. */
export function parseAgentSettings(path: string, source: string | undefined): AgentSettingsDocument {
	if (source === undefined) return { path, exists: false, raw: {} };
	if (!source.trim()) throw new Error(`${path} is empty`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(source.replace(/^\uFEFF/, ""));
	} catch {
		throw new Error(`${path} is not valid JSON`);
	}
	if (!isRecord(parsed)) throw new Error(`${path} must contain a JSON object`);
	return { path, exists: true, raw: { ...parsed } };
}

export function serializeAgentSettings(raw: RawEntry): string {
	return `${JSON.stringify(raw, null, 2)}\n`;
}

/**
 * The saved default, or nothing. pi needs both halves and ignores a lone
 * `defaultProvider`, so a half-written pair reads as "no default" here too.
 */
export function defaultModelOf(document: AgentSettingsDocument): DefaultModel | undefined {
	const provider = text(document.raw.defaultProvider);
	const id = text(document.raw.defaultModel);
	return provider && id ? { provider, id } : undefined;
}

export function sameDefaultModel(a: DefaultModel | undefined, b: DefaultModel | undefined): boolean {
	if (!a || !b) return a === b;
	return a.provider === b.provider && a.id === b.id;
}

/**
 * The saved model-scope patterns, or nothing when every available model is in
 * scope. pi treats both an absent key and an empty list as "no scoping", so the
 * view normalises either to undefined instead of exposing two spellings.
 */
export function enabledModelsOf(document: AgentSettingsDocument): string[] | undefined {
	const value = document.raw.enabledModels;
	if (!Array.isArray(value)) return undefined;
	const patterns: string[] = [];
	for (const entry of value) {
		const pattern = text(entry);
		if (pattern && !patterns.includes(pattern)) patterns.push(pattern);
	}
	return patterns.length ? patterns : undefined;
}

/**
 * Writes the pair pi reads, or removes both when the default is cleared: leaving
 * one behind would name a provider whose model pi then has to guess.
 */
export function withDefaultModel(document: AgentSettingsDocument, model: DefaultModel | null): AgentSettingsDocument {
	const raw: RawEntry = { ...document.raw };
	if (model) {
		raw.defaultProvider = model.provider;
		raw.defaultModel = model.id;
		// pi falls back to another scoped model if the default is outside enabledModels.
		// Append to the original array to retain the user's order and thinking levels.
		if (Array.isArray(raw.enabledModels) && needsScopeEntry(enabledModelsOf(document), model)) {
			raw.enabledModels = [...raw.enabledModels, scopeModelKey(model)];
		}
	} else {
		delete raw.defaultProvider;
		delete raw.defaultModel;
	}
	return { ...document, exists: true, raw };
}

/** Follows a provider rename, so the default keeps naming the same endpoint. */
export function renameDefaultProvider(
	document: AgentSettingsDocument,
	from: string,
	to: string,
): AgentSettingsDocument {
	if (text(document.raw.defaultProvider) !== from) return document;
	return { ...document, raw: { ...document.raw, defaultProvider: to } };
}

/**
 * Follows a provider rename in the scoped-model patterns as well, so an exact
 * `provider/model` or `provider/*` entry keeps naming the same endpoint. Bare
 * model-id patterns carry no provider and need no rewrite.
 */
export function renameEnabledProvider(
	document: AgentSettingsDocument,
	from: string,
	to: string,
): AgentSettingsDocument {
	const patterns = enabledModelsOf(document);
	if (!patterns) return document;
	const prefix = `${from}/`;
	let changed = false;
	const next = patterns.map((pattern) => {
		if (!pattern.startsWith(prefix)) return pattern;
		changed = true;
		return `${to}/${pattern.slice(prefix.length)}`;
	});
	if (!changed) return document;
	return { ...document, raw: { ...document.raw, enabledModels: next } };
}
