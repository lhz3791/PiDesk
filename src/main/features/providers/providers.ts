/**
 * User-level model providers for the local agent: the endpoints of pi's
 * `models.json`, the API keys of its `auth.json`, the default model and the
 * scoped-model patterns its `settings.json` names.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { HarnessId } from "@shared/domain/harness";
import {
	defaultModelOf,
	enabledModelsOf,
	renameDefaultProvider,
	renameEnabledProvider,
	serializeAgentSettings,
	withDefaultModel,
	type AgentSettingsDocument,
} from "@shared/domain/agent-settings";
import {
	configuredBuiltinProviders,
	summarizeBuiltinCatalog,
	type CatalogProvider,
} from "@shared/domain/builtin-providers";
import {
	applyModelProvider,
	removeModelProvider,
	serializeModelsDocument,
	summarizeModelsDocument,
	withSchema,
	type ModelsDocument,
} from "@shared/domain/model-providers";
import type { DefaultModel, ModelProviderConfig, ModelProviderInput } from "@shared/protocol/types";

import { serializeAuth, storedApiKey, withApiKey } from "./auth";
import { localProviderFiles, readAuth, readDocument, readSettings, type ProviderFiles } from "./files";
import { knownCatalog } from "./known-models";
import { deleteCodexProvider, listCodexProviders, saveCodexProvider, setCodexDefaultModel } from "./codex";
import { deleteGrokProvider, listGrokProviders, saveGrokProvider, setGrokDefaultModel } from "./grok";
import {
	deleteOpenCodeProvider,
	listOpenCodeProviders,
	saveOpenCodeProvider,
	setOpenCodeDefaultModel,
} from "./opencode";

export { localModelsPath } from "./files";

function unsupportedProviderPath(harness: HarnessId): string {
	if (harness === "gemini") return join(homedir(), ".gemini", "settings.json");
	return join(homedir(), ".claude.json");
}

function summarize(
	document: ModelsDocument,
	auth: Record<string, unknown>,
	settings: AgentSettingsDocument,
): ModelProviderConfig {
	const view = summarizeModelsDocument(document);
	const defaultModel = defaultModelOf(settings);
	const enabledModels = enabledModelsOf(settings);
	return {
		...view,
		settingsPath: settings.path,
		...(defaultModel ? { defaultModel } : {}),
		...(enabledModels ? { enabledModels } : {}),
		providers: view.providers.map((p) => ({ ...p, hasKey: storedApiKey(auth, p.id) !== undefined })),
	};
}

/** Every provider of the selected harness, with its models and saved default. */
export async function listModelProviders(harness: HarnessId = "pi"): Promise<ModelProviderConfig> {
	if (harness === "opencode") return listOpenCodeProviders();
	if (harness === "codex") return listCodexProviders();
	if (harness === "grok") return listGrokProviders();
	if (harness !== "pi") {
		const path = unsupportedProviderPath(harness);
		return { path, settingsPath: path, exists: existsSync(path), providers: [] };
	}
	const files = localProviderFiles();
	const auth = await readAuth(files);
	return summarize(await readDocument(files), auth, await readSettings(files));
}

async function builtinCatalog(): Promise<CatalogProvider[]> {
	const catalog = await knownCatalog();
	return summarizeBuiltinCatalog(catalog.documents, catalog.names);
}

/** The built-in providers of pi that have a credential in `auth.json`. */
export async function listBuiltinProviders(harness: HarnessId = "pi") {
	if (harness !== "pi") return [];
	const files = localProviderFiles();
	return configuredBuiltinProviders(await builtinCatalog(), await readAuth(files));
}

function documentHasModel(document: ModelsDocument, model: DefaultModel): boolean {
	const provider = summarizeModelsDocument(document).providers.find((entry) => entry.id === model.provider);
	return Boolean(provider?.models.some((entry) => entry.id === model.id));
}

/** Whether a document, or a built-in provider's catalog, describes the model a default names. */
async function namesModel(document: ModelsDocument, model: DefaultModel): Promise<boolean> {
	if (documentHasModel(document, model)) return true;
	const builtins = await builtinCatalog();
	return builtins.some(
		(entry) => entry.id === model.provider && entry.models.some((candidate) => candidate.id === model.id),
	);
}

/** Writes the default model, or clears it. */
export async function setDefaultModel(
	model: DefaultModel | null,
	harness: HarnessId = "pi",
): Promise<ModelProviderConfig> {
	if (harness === "opencode") return setOpenCodeDefaultModel(model);
	if (harness === "codex") return setCodexDefaultModel(model);
	if (harness === "grok") return setGrokDefaultModel(model);
	if (harness !== "pi") throw new Error(`Provider editing is not supported for ${harness} yet`);
	const files = localProviderFiles();
	const document = await readDocument(files);
	const settings = await readSettings(files);
	if (model && !(await namesModel(document, model))) {
		throw new Error(`Unknown model: ${model.provider}/${model.id}`);
	}
	const next = withDefaultModel(settings, model);
	await files.writeSettings(serializeAgentSettings(next.raw));
	return summarize(document, await readAuth(files), next);
}

/** Keeps the saved default pointing at something that exists after an edit. */
async function keepDefault(
	files: ProviderFiles,
	settings: AgentSettingsDocument,
	document: ModelsDocument,
	renamed?: { from: string; to: string },
): Promise<AgentSettingsDocument> {
	let moved = settings;
	if (renamed) {
		moved = renameEnabledProvider(renameDefaultProvider(moved, renamed.from, renamed.to), renamed.from, renamed.to);
	}
	const current = defaultModelOf(moved);
	const next = current && !(await namesModel(document, current)) ? withDefaultModel(moved, null) : moved;
	if (JSON.stringify(next.raw) === JSON.stringify(settings.raw)) return settings;
	await files.writeSettings(serializeAgentSettings(next.raw));
	return next;
}

/** Writes one provider and its key. */
export async function saveModelProvider(
	input: ModelProviderInput,
	harness: HarnessId = "pi",
): Promise<ModelProviderConfig> {
	if (harness === "opencode") return saveOpenCodeProvider(input);
	if (harness === "codex") return saveCodexProvider(input);
	if (harness === "grok") return saveGrokProvider(input);
	if (harness !== "pi") throw new Error(`Provider editing is not supported for ${harness} yet`);
	const files = localProviderFiles();
	const document = await readDocument(files);
	const settings = await readSettings(files);
	const applied = applyModelProvider(document, input);
	const previousId = input.previousId?.trim();
	const renamed = previousId && previousId !== input.id ? previousId : undefined;
	if (applied.plainKey || applied.configKey || renamed) {
		const auth = await readAuth(files);
		const kept = renamed ? auth[renamed] : undefined;
		let next = renamed ? withApiKey(auth, renamed, null) : auth;
		if (applied.plainKey) next = withApiKey(next, input.id, applied.plainKey);
		else if (applied.configKey) next = withApiKey(next, input.id, null);
		else if (kept !== undefined) next = { ...next, [input.id]: kept };
		await files.writeAuth(serializeAuth(next));
	}
	await files.writeModels(serializeModelsDocument(withSchema(applied.document.raw)));
	const kept = await keepDefault(
		files,
		settings,
		applied.document,
		renamed ? { from: renamed, to: input.id } : undefined,
	);
	return summarize(applied.document, await readAuth(files), kept);
}

/** Removes a provider, the key stored for it, and a default that named it. */
export async function deleteModelProvider(id: string, harness: HarnessId = "pi"): Promise<ModelProviderConfig> {
	if (harness === "opencode") return deleteOpenCodeProvider(id);
	if (harness === "codex") return deleteCodexProvider(id);
	if (harness === "grok") return deleteGrokProvider(id);
	if (harness !== "pi") throw new Error(`Provider editing is not supported for ${harness} yet`);
	const files = localProviderFiles();
	const document = removeModelProvider(await readDocument(files), id);
	const auth = await readAuth(files);
	if (auth[id] !== undefined) await files.writeAuth(serializeAuth(withApiKey(auth, id, null)));
	await files.writeModels(serializeModelsDocument(withSchema(document.raw)));
	const settings = await keepDefault(files, await readSettings(files), document);
	return summarize(document, withApiKey(auth, id, null), settings);
}
