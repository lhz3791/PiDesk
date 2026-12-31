/**
 * Fetches the model catalog of one provider endpoint.
 *
 * The key is resolved here — typed in the form, stored in `auth.json`, or
 * configured as `$NAME`/`!command` in `models.json`, in that order — and never
 * returned: the form gets model metadata only. What the listing leaves out is
 * filled from the selected CLI only.
 */
import { exec } from "node:child_process";
import { promisify } from "node:util";

import type { HarnessId } from "@shared/domain/harness";
import {
	catalogErrorMessage,
	catalogFallbacks,
	catalogNextUrl,
	catalogRequest,
	parseModelCatalog,
	type CatalogRequest,
} from "@shared/domain/model-catalog";
import { MODEL_APIS } from "@shared/domain/model-providers";
import { enrichModel, findKnownModel, isChatModel, readKnownModelSpec } from "@shared/domain/model-specs";
import type { ProviderCatalog, ProviderCatalogInput, ProviderModelSummary } from "@shared/protocol/types";

import { storedApiKey } from "./auth";
import { knownModels } from "./known-models";
import { localProviderFiles, readAuth, readDocument } from "./files";
import { readCodexProviderApiKey } from "./codex";
import { readGrokProviderApiKey } from "./grok";
import { readOpenCodeProviderApiKey } from "./opencode";

const execAsync = promisify(exec);

const TIMEOUT_MS = 20_000;
/** A listing that paginates forever is broken; stop instead of hanging the form. */
const MAX_PAGES = 10;
/** Hard cap on a single catalog HTTP response so a misconfigured endpoint cannot OOM. */
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
/** pi's own marker for a key that is an instruction rather than a secret. */
const CONFIG_VALUE = /^[$!]/;
const OPENCODE_ENV_REF = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Resolves `$NAME` and `!command` in the local environment pi uses. */
async function resolveConfigKey(value: string): Promise<string | undefined> {
	if (value.startsWith("!")) {
		const command = value.slice(1).trim();
		if (!command) return undefined;
		try {
			const { stdout } = await execAsync(command, { timeout: TIMEOUT_MS, windowsHide: true });
			return stdout.trim() || undefined;
		} catch {
			return undefined;
		}
	}
	const name = value.replace(/^\$\{?/, "").replace(/\}$/, "");
	if (!ENV_NAME.test(name)) return undefined;
	return process.env[name]?.trim() || undefined;
}

/** The key for one request: the form's, then the stored one, then the configured one. */
async function apiKeyFor(input: ProviderCatalogInput, harness: HarnessId): Promise<string | undefined> {
	const typed = input.apiKey?.trim();
	if (typed) {
		const ocEnv = OPENCODE_ENV_REF.exec(typed);
		if (ocEnv) return process.env[ocEnv[1]!]?.trim() || undefined;
		if (!CONFIG_VALUE.test(typed)) return typed;
		// Never run unsaved `!command` values supplied directly over IPC; only
		// saved `models.json` entries (or `$ENV` references) are resolved here.
		return typed.startsWith("!") ? undefined : resolveConfigKey(typed);
	}
	if (input.providerId) {
		if (harness === "opencode") return readOpenCodeProviderApiKey(input.providerId);
		if (harness === "codex") return readCodexProviderApiKey(input.providerId);
		if (harness === "grok") return readGrokProviderApiKey(input.providerId);
		if (harness !== "pi") return undefined;
		const files = localProviderFiles();
		const stored = storedApiKey(await readAuth(files), input.providerId);
		if (stored) return stored;
		const providers = (await readDocument(files)).raw.providers;
		const entry = isRecord(providers) ? providers[input.providerId] : undefined;
		const configured = isRecord(entry) && typeof entry.apiKey === "string" ? entry.apiKey : undefined;
		if (!configured) return undefined;
		return CONFIG_VALUE.test(configured) ? resolveConfigKey(configured) : configured;
	}
	return undefined;
}

interface CatalogAnswer {
	status: number;
	body: string;
}

/** A non-2xx listing answer; the status is kept so the caller can fall back. */
class CatalogHttpError extends Error {
	constructor(
		readonly status: number,
		detail?: string,
	) {
		super(`The endpoint answered ${status}${detail ? `: ${detail}` : ""}`);
		this.name = "CatalogHttpError";
	}
}

/** One listing page, parsed; a refusal becomes an error with the endpoint's reason. */
async function readPage(
	get: (request: CatalogRequest) => Promise<CatalogAnswer>,
	request: CatalogRequest,
): Promise<unknown> {
	const answer = await get(request);
	if (answer.status < 200 || answer.status >= 300) {
		throw new CatalogHttpError(answer.status, catalogErrorMessage(answer.body));
	}
	try {
		return JSON.parse(answer.body);
	} catch {
		throw new Error("The endpoint did not answer with JSON");
	}
}

async function localGet(url: string, headers: Record<string, string>): Promise<CatalogAnswer> {
	const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
	const declared = Number(response.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > MAX_CATALOG_BYTES) {
		await response.body?.cancel();
		throw new Error("The endpoint's model listing is too large");
	}
	if (!response.body) return { status: response.status, body: "" };
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_CATALOG_BYTES) {
			await reader.cancel();
			throw new Error("The endpoint's model listing is too large");
		}
		chunks.push(value);
	}
	return { status: response.status, body: Buffer.concat(chunks, total).toString("utf8") };
}

/**
 * Every chat model the endpoint serves, following pagination up to a sane limit.
 */
export async function fetchProviderModels(
	input: ProviderCatalogInput,
	harness: HarnessId = "pi",
	sessionModels: readonly unknown[] = [],
): Promise<ProviderCatalog> {
	const baseUrl = input.baseUrl?.trim() ?? "";
	if (!/^https?:\/\//i.test(baseUrl)) throw new Error("Enter an http:// or https:// base URL for a model provider");
	const catalogUrl = input.catalogUrl?.trim();
	if (catalogUrl && !/^https?:\/\//i.test(catalogUrl)) throw new Error("Enter an http:// or https:// models URL");
	if (!MODEL_APIS.includes(input.api)) throw new Error("Choose one of the supported API protocols");
	const key = await apiKeyFor(input, harness);
	const get = (request: CatalogRequest) => localGet(request.url, request.headers);

	const models = new Map<string, ProviderModelSummary>();
	const collect = (body: unknown) => {
		for (const model of parseModelCatalog(body)) if (!models.has(model.id)) models.set(model.id, model);
	};

	let request = catalogRequest({ ...input, baseUrl, catalogUrl }, key);
	let body: unknown;
	try {
		body = await readPage(get, request);
	} catch (cause) {
		if (!(cause instanceof CatalogHttpError) || (cause.status !== 404 && cause.status !== 405)) throw cause;
		const fallbacks = catalogFallbacks({ ...input, baseUrl, catalogUrl }, key).filter(
			(next) => next.url !== request.url,
		);
		let found = false;
		for (const fallback of fallbacks) {
			try {
				body = await readPage(get, fallback);
				request = fallback;
				found = true;
				break;
			} catch {
				// This location is missing too; try the next one.
			}
		}
		if (!found) {
			throw new Error(
				`${cause.message}. If this endpoint lists models somewhere else, enter that URL as the models URL.`,
				{ cause },
			);
		}
	}
	collect(body);
	for (let page = 1; page < MAX_PAGES; page++) {
		const next = catalogNextUrl(input.api, body, request.url);
		if (!next) break;
		request = { ...request, url: next };
		body = await readPage(get, request);
		collect(body);
	}
	if (!models.size) throw new Error("The endpoint returned no models");

	// Only Pi owns the on-disk catalog. Match other kernels by exact ID
	// and provider so that two endpoints can use different token limits.
	const specs = harness === "pi" ? await knownModels() : undefined;
	const native = new Map<string, ReturnType<typeof readKnownModelSpec>>();
	for (const raw of sessionModels) {
		const model = readKnownModelSpec(raw);
		if (!model || (input.providerId && model.provider !== input.providerId)) continue;
		native.set(model.id, native.has(model.id) ? undefined : model);
	}
	const chat: ProviderModelSummary[] = [];
	let skipped = 0;
	for (const model of models.values()) {
		const spec = specs ? findKnownModel(specs, model.id, { baseUrl, api: input.api }) : native.get(model.id);
		if (!isChatModel(model.id, spec)) {
			skipped++;
			continue;
		}
		chat.push(enrichModel(model, spec));
	}
	if (!chat.length) throw new Error("The endpoint listed no chat models");
	return { models: chat, skipped, catalog: specs ? specs.size > 0 : chat.some((model) => model.source === "catalog") };
}
