/**
 * pi's built-in providers and the credentials `pi auth` (or the CLI login flow)
 * stores for them.
 *
 * Built-ins live in pi's shipped catalog, not in the user's `models.json`, and
 * their credentials live in `auth.json` as OAuth sessions or stored API keys.
 * Summarizing them here keeps the main process's file reads and the renderer's
 * built-in tab on one pure shape.
 */
import type { BuiltinProviderAuth, BuiltinProviderSummary, ProviderModelSummary } from "../protocol/types";

import { readKnownModelSpec } from "./model-specs";

/** One built-in provider known to pi's catalog, before checking credentials. */
export interface CatalogProvider {
	id: string;
	name?: string;
	baseUrl: string;
	api: string;
	models: ProviderModelSummary[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function inputOf(value: string[] | undefined): string[] {
	const entries = (value ?? []).filter((entry) => entry === "text" || entry === "image");
	return entries.length ? entries : ["text"];
}

function modelOf(spec: ReturnType<typeof readKnownModelSpec>): ProviderModelSummary | undefined {
	if (!spec || spec.type !== "chat") return undefined;
	const summary: ProviderModelSummary = {
		id: spec.id,
		reasoning: spec.reasoning === true,
		input: inputOf(spec.input),
	};
	if (spec.name) summary.name = spec.name;
	if (spec.contextWindow !== undefined) summary.contextWindow = spec.contextWindow;
	if (spec.maxTokens !== undefined) summary.maxTokens = spec.maxTokens;
	return summary;
}

/**
 * Groups pi's catalog documents (`{ <api>: { "chat:<id>": {…} } }`) by the
 * provider that serves each model. Non-chat models are left out, as pi's own
 * provider listing does; duplicate ids keep the first spec seen.
 */
export function summarizeBuiltinCatalog(
	documents: readonly unknown[],
	names: Record<string, string> = {},
): CatalogProvider[] {
	const byProvider = new Map<string, { baseUrl: string; api: string; models: Map<string, ProviderModelSummary> }>();
	for (const document of documents) {
		if (!isRecord(document)) continue;
		for (const group of Object.values(document)) {
			if (!isRecord(group)) continue;
			for (const value of Object.values(group)) {
				const spec = readKnownModelSpec(value);
				if (!spec || !spec.provider) continue;
				const model = modelOf(spec);
				if (!model) continue;
				let entry = byProvider.get(spec.provider);
				if (!entry) {
					entry = { baseUrl: spec.baseUrl, api: spec.api, models: new Map() };
					byProvider.set(spec.provider, entry);
				}
				if (!entry.models.has(model.id)) entry.models.set(model.id, model);
			}
		}
	}
	return [...byProvider.entries()]
		.map(([id, entry]): CatalogProvider => {
			const name = names[id];
			return {
				id,
				...(name ? { name } : {}),
				baseUrl: entry.baseUrl,
				api: entry.api,
				models: [...entry.models.values()],
			};
		})
		.sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: "base" }));
}

function credentialOf(entry: unknown): BuiltinProviderAuth | undefined {
	if (!isRecord(entry)) return undefined;
	if (entry.type === "oauth") return "oauth";
	if (entry.type === "api_key" && text(entry.key)) return "api_key";
	return undefined;
}

/**
 * The built-ins with a credential in `auth.json`.
 *
 * `auth.json` may also hold keys for custom endpoints and aliases (`bigmodel`,
 * `OpenDesign`); only ids pi's catalog knows belong in the built-in tab, or a
 * custom endpoint would appear in both tabs.
 */
export function configuredBuiltinProviders(
	catalog: readonly CatalogProvider[],
	auth: Record<string, unknown>,
): BuiltinProviderSummary[] {
	const configured: BuiltinProviderSummary[] = [];
	for (const provider of catalog) {
		const authType = credentialOf(auth[provider.id]);
		if (!authType) continue;
		configured.push({ ...provider, auth: authType });
	}
	return configured;
}
