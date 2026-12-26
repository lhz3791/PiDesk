/**
 * The provider model catalog: the request each protocol makes, the answers it
 * accepts, the merge into the form's rows, and the local round trip that
 * resolves the key, completes the specs from pi's catalog and drops the models
 * pi cannot chat with.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	catalogErrorMessage,
	catalogFallbacks,
	catalogNextUrl,
	catalogRequest,
	parseModelCatalog,
} from "../src/shared/domain/model-catalog";
import type { ProviderCatalogInput } from "../src/shared/protocol/types";
import { fetchProviderModels, saveModelProvider } from "../src/main/features/providers";
import { emptyModel, mergeFetchedModels } from "../src/renderer/src/features/settings/lib/provider-form";

const openai: ProviderCatalogInput = { baseUrl: "https://api.acme.example/v1/", api: "openai-completions" };

describe("catalog request", () => {
	it("asks the OpenAI-compatible listing with a bearer key", () => {
		expect(catalogRequest(openai, "sk-1")).toEqual({
			url: "https://api.acme.example/v1/models",
			headers: { Accept: "application/json", Authorization: "Bearer sk-1" },
		});
		expect(catalogRequest({ ...openai, api: "openai-responses" }).headers.Authorization).toBeUndefined();
	});

	it("asks Anthropic with its version header, honouring a base that already has /v1", () => {
		const request = catalogRequest({ baseUrl: "https://api.anthropic.com", api: "anthropic-messages" }, "sk-a");
		expect(request.url).toBe("https://api.anthropic.com/v1/models?limit=1000");
		expect(request.headers).toMatchObject({ "x-api-key": "sk-a", "anthropic-version": "2023-06-01" });
		const relay = catalogRequest(
			{ baseUrl: "https://relay.example/v1", api: "anthropic-messages", authHeader: true },
			"sk-a",
		);
		expect(relay.url).toBe("https://relay.example/v1/models?limit=1000");
		expect(relay.headers.Authorization).toBe("Bearer sk-a");
		expect(relay.headers["x-api-key"]).toBeUndefined();
	});

	it("asks Google with the key as a header, adding the version only to a bare host", () => {
		const versioned = catalogRequest(
			{ baseUrl: "https://generativelanguage.googleapis.com/v1beta", api: "google-generative-ai" },
			"g-1",
		);
		expect(versioned.url).toBe("https://generativelanguage.googleapis.com/v1beta/models");
		expect(versioned.headers["x-goog-api-key"]).toBe("g-1");
		const bare = catalogRequest({ baseUrl: "https://generativelanguage.googleapis.com", api: "google-generative-ai" });
		expect(bare.url).toBe("https://generativelanguage.googleapis.com/v1beta/models");
	});

	it("lists from an explicit models URL with the protocol's own headers", () => {
		const request = catalogRequest(
			{
				baseUrl: "https://relay.example/apps/anthropic",
				api: "anthropic-messages",
				catalogUrl: "https://relay.example/catalog/models",
			},
			"sk-a",
		);
		expect(request.url).toBe("https://relay.example/catalog/models");
		expect(request.headers).toMatchObject({ "x-api-key": "sk-a", "anthropic-version": "2023-06-01" });
	});
});

describe("catalog fallbacks", () => {
	it("offers the root listing of the same host", () => {
		const input: ProviderCatalogInput = { baseUrl: "https://relay.example/apps/anthropic", api: "anthropic-messages" };
		const fallbacks = catalogFallbacks(input, "sk-1");
		expect(fallbacks.map((request) => request.url)).toEqual([
			"https://relay.example/v1/models",
			"https://relay.example/apps/anthropic/models",
		]);
		expect(fallbacks[0]!.headers.Authorization).toBe("Bearer sk-1");
		expect(fallbacks[1]!.headers["x-api-key"]).toBe("sk-1");
	});

	it("keeps the Anthropic spelling only for a base without /v1", () => {
		const urls = catalogFallbacks({ baseUrl: "https://relay.example/v1", api: "anthropic-messages" }).map(
			(request) => request.url,
		);
		expect(urls).toEqual(["https://relay.example/v1/models"]);
	});

	it("probes nothing when the models URL is explicit", () => {
		expect(catalogFallbacks({ ...openai, catalogUrl: "https://api.acme.example/elsewhere/models" }, "sk-1")).toEqual(
			[],
		);
	});
});

describe("catalog parsing", () => {
	it("reads the OpenAI, Anthropic and Google shapes", () => {
		expect(
			parseModelCatalog({
				data: [
					{ id: "gpt-x", context_length: 200000, max_output_tokens: 32000 },
					{ id: "claude-x", display_name: "Claude X", context_window: 180000 },
				],
			}),
		).toEqual([
			{ id: "gpt-x", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 32000 },
			{ id: "claude-x", name: "Claude X", reasoning: false, input: ["text"], contextWindow: 180000 },
		]);
		expect(
			parseModelCatalog({
				models: [
					{
						name: "models/gemini-x",
						displayName: "Gemini X",
						inputTokenLimit: 1000000,
						outputTokenLimit: 8192,
					},
				],
			}),
		).toEqual([
			{ id: "gemini-x", name: "Gemini X", reasoning: false, input: ["text"], contextWindow: 1000000, maxTokens: 8192 },
		]);
	});

	it("accepts a bare array, skips unusable entries and deduplicates", () => {
		expect(
			parseModelCatalog([
				{ id: "a" },
				{ id: "a", name: "again" },
				{ id: "  " },
				{ nope: true },
				"plain",
				{ id: "b", reasoning: true, input_modalities: ["text", "image"] },
			]),
		).toEqual([
			{ id: "a", reasoning: false, input: ["text"] },
			{ id: "b", reasoning: true, input: ["text", "image"] },
		]);
		expect(parseModelCatalog({ object: "list" })).toEqual([]);
		expect(parseModelCatalog(null)).toEqual([]);
	});

	it("recognises OpenRouter-style capabilities", () => {
		expect(
			parseModelCatalog({
				data: [
					{
						id: "vendor/model",
						name: "Vendor Model",
						architecture: { input_modalities: ["text", "image"] },
						supported_parameters: ["include_reasoning", "tools"],
					},
				],
			}),
		).toEqual([{ id: "vendor/model", name: "Vendor Model", reasoning: true, input: ["text", "image"] }]);
	});

	it("follows Anthropic and Google pagination only", () => {
		const anthropic = catalogNextUrl(
			"anthropic-messages",
			{ has_more: true, last_id: "claude-1" },
			"https://a/v1/models?limit=1000",
		);
		expect(anthropic).toBe("https://a/v1/models?limit=1000&after_id=claude-1");
		expect(catalogNextUrl("anthropic-messages", { has_more: false }, "https://a/v1/models")).toBeUndefined();
		const google = catalogNextUrl("google-generative-ai", { nextPageToken: "tok" }, "https://g/v1beta/models");
		expect(google).toBe("https://g/v1beta/models?pageToken=tok");
		expect(
			catalogNextUrl("openai-completions", { has_more: true, last_id: "x" }, "https://a/v1/models"),
		).toBeUndefined();
	});

	it("extracts the reason an endpoint gave for refusing", () => {
		expect(catalogErrorMessage('{"error":{"message":"bad key"}}')).toBe("bad key");
		expect(catalogErrorMessage('{"error":"nope"}')).toBe("nope");
		expect(catalogErrorMessage('{"message":"gone"}')).toBe("gone");
		expect(catalogErrorMessage("<html>")).toBeUndefined();
	});
});

describe("merging a catalog into the form", () => {
	it("keeps edited rows, drops empty ones and appends the newcomers", () => {
		const rows = [{ ...emptyModel(), id: "kept", contextWindow: "4096" }, emptyModel()];
		const merged = mergeFetchedModels(rows, [
			{ id: "kept", reasoning: true, input: ["text"] },
			{ id: "new", name: "New", reasoning: false, input: ["text", "image"], contextWindow: 128000, source: "catalog" },
		]);
		expect(merged).toEqual([
			{ id: "kept", name: "", reasoning: false, image: false, contextWindow: "4096", maxTokens: "" },
			{
				id: "new",
				name: "New",
				reasoning: false,
				image: true,
				contextWindow: "128000",
				maxTokens: "",
				source: "catalog",
			},
		]);
	});

	it("completes a row an earlier fetch left unverified, without touching typed values", () => {
		const rows = [
			{ ...emptyModel(), id: "bare", source: "endpoint" as const },
			{ ...emptyModel(), id: "typed", contextWindow: "4096", source: "endpoint" as const },
			{ ...emptyModel(), id: "manual", contextWindow: "2048" },
		];
		const fetched = [
			{
				id: "bare",
				name: "Bare",
				reasoning: true,
				input: ["text", "image"],
				contextWindow: 1000000,
				source: "catalog" as const,
			},
			{ id: "typed", reasoning: true, input: ["text"], contextWindow: 1000000, source: "catalog" as const },
			{ id: "manual", reasoning: true, input: ["text"], contextWindow: 1000000, source: "catalog" as const },
		];
		const merged = mergeFetchedModels(rows, fetched);
		expect(merged[0]).toMatchObject({
			contextWindow: "1000000",
			name: "Bare",
			reasoning: true,
			image: true,
			source: "catalog",
		});
		expect(merged[1]).toMatchObject({ contextWindow: "4096", reasoning: true });
		// A row the user wrote by hand is theirs: no source, no second guessing.
		expect(merged[2]).toMatchObject({ contextWindow: "2048", reasoning: false });
		expect(merged[2]?.source).toBeUndefined();
	});
});

/**
 * A scratch pi installation: the CLI the runtime resolves, and optionally the
 * catalog it ships. Pointing PIDESK_CLI at it keeps the specs deterministic —
 * the pi on the test machine must not decide what these assertions see.
 */
function fakePi(root: string, catalog?: Record<string, unknown>): string {
	const packageDir = join(root, "node_modules", "@earendil-works", "pi-coding-agent");
	mkdirSync(join(packageDir, "dist"), { recursive: true });
	const cli = join(packageDir, "dist", "cli.js");
	writeFileSync(cli, 'console.log("9.9.9");\n');
	if (catalog) {
		const data = join(root, "node_modules", "@earendil-works", "pi-ai", "dist", "providers", "data");
		mkdirSync(data, { recursive: true });
		writeFileSync(join(data, "acme.json"), JSON.stringify(catalog));
	}
	return cli;
}

/** One catalog entry in pi's own shape. */
function spec(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: "chat",
		id,
		name: id.toUpperCase(),
		api: "openai-completions",
		provider: "acme",
		baseUrl: "https://api.acme.example/v1",
		input: ["text"],
		reasoning: false,
		contextWindow: 128000,
		maxTokens: 8192,
		...extra,
	};
}

describe("fetching a catalog from a local endpoint", () => {
	let agentDir: string;
	let piDir: string;
	let server: Server;
	let origin: string;
	let base: string;
	let seen: { path: string; authorization?: string; apiKey?: string }[];
	let respond: (path: string) => { status: number; body: string };

	beforeEach(async () => {
		agentDir = mkdtempSync(join(tmpdir(), "pidesk-catalog-"));
		piDir = mkdtempSync(join(tmpdir(), "pidesk-catalog-pi-"));
		process.env.PI_AGENT_DIR = agentDir;
		process.env.PIDESK_CLI = fakePi(piDir);
		seen = [];
		respond = () => ({
			status: 200,
			body: JSON.stringify({ data: [{ id: "model-a" }, { id: "model-b", context_length: 64000 }] }),
		});
		server = createServer((request, response) => {
			seen.push({
				path: request.url ?? "",
				authorization: request.headers.authorization,
				apiKey: request.headers["x-api-key"] as string | undefined,
			});
			const answer = respond(request.url ?? "");
			response.writeHead(answer.status, { "Content-Type": "application/json" });
			response.end(answer.body);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		base = `${origin}/v1`;
	});

	afterEach(async () => {
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
		rmSync(agentDir, { recursive: true, force: true });
		rmSync(piDir, { recursive: true, force: true });
		delete process.env.PI_AGENT_DIR;
		delete process.env.PIDESK_CLI;
		delete process.env.PIDESK_CATALOG_KEY;
	});

	it("authenticates with the stored key and parses the answer", async () => {
		await saveModelProvider({
			id: "acme",
			baseUrl: base,
			api: "openai-completions",
			apiKey: "sk-stored",
			models: [{ id: "placeholder" }],
		});
		const catalog = await fetchProviderModels({ providerId: "acme", baseUrl: base, api: "openai-completions" });
		expect(catalog).toEqual({
			models: [
				{ id: "model-a", reasoning: false, input: ["text"], source: "endpoint" },
				{ id: "model-b", reasoning: false, input: ["text"], contextWindow: 64000, source: "endpoint" },
			],
			skipped: 0,
			catalog: false,
		});
		expect(seen).toEqual([{ path: "/v1/models", authorization: "Bearer sk-stored", apiKey: undefined }]);
	});

	it("completes bare ids from pi's catalog and drops non-chat models", async () => {
		process.env.PIDESK_CLI = fakePi(piDir, {
			"openai-completions": {
				"chat:model-a": spec("model-a", {
					name: "Model A",
					reasoning: true,
					input: ["text", "image"],
					contextWindow: 1000000,
					maxTokens: 65536,
				}),
				"image:draw-x": spec("draw-x", { type: "image" }),
			},
		});
		respond = () => ({
			status: 200,
			body: JSON.stringify({ data: [{ id: "model-a" }, { id: "draw-x" }, { id: "clip-video" }, { id: "unknown-x" }] }),
		});
		const catalog = await fetchProviderModels({ baseUrl: base, api: "openai-completions" });
		expect(catalog.catalog).toBe(true);
		expect(catalog.skipped).toBe(2);
		expect(catalog.models).toEqual([
			{
				id: "model-a",
				name: "Model A",
				reasoning: true,
				input: ["text", "image"],
				contextWindow: 1000000,
				maxTokens: 65536,
				source: "catalog",
			},
			{ id: "unknown-x", reasoning: false, input: ["text"], source: "endpoint" },
		]);
	});

	it.each(["codex", "opencode"] as const)(
		"uses only %s session specs even with a Pi catalog installed",
		async (harness) => {
			process.env.PIDESK_CLI = fakePi(piDir, {
				"openai-completions": { "chat:model-a": spec("model-a", { contextWindow: 111 }) },
			});
			const request = { baseUrl: base, api: "openai-completions" as const, providerId: "team", apiKey: "typed" };
			const plain = await fetchProviderModels(request, harness);
			expect(plain.catalog).toBe(false);
			expect(plain.models[0]?.contextWindow).toBeUndefined();
			const native = await fetchProviderModels(request, harness, [
				{ provider: "other", id: "model-a", contextWindow: 222 },
				{ provider: "team", id: "model-a", contextWindow: 333 },
				{ provider: "team", id: "model-b", contextWindow: 444 },
			]);
			expect(native.models[0]).toMatchObject({ contextWindow: 333, source: "catalog" });
			expect(native.models[1]).toMatchObject({ contextWindow: 64000 });
		},
	);

	it("keeps the endpoint's own numbers over the catalog's", async () => {
		process.env.PIDESK_CLI = fakePi(piDir, {
			"openai-completions": { "chat:model-b": spec("model-b", { contextWindow: 128000 }) },
		});
		const catalog = await fetchProviderModels({ baseUrl: base, api: "openai-completions" });
		expect(catalog.models[1]).toMatchObject({
			id: "model-b",
			contextWindow: 64000,
			maxTokens: 8192,
			source: "catalog",
		});
	});

	it("prefers a key typed in the form over the stored one", async () => {
		await saveModelProvider({
			id: "acme",
			baseUrl: base,
			api: "openai-completions",
			apiKey: "sk-stored",
			models: [{ id: "placeholder" }],
		});
		await fetchProviderModels({
			providerId: "acme",
			baseUrl: base,
			api: "openai-completions",
			apiKey: "sk-typed",
		});
		expect(seen[0]?.authorization).toBe("Bearer sk-typed");
	});

	it("resolves $NAME and !command keys the way pi would", async () => {
		process.env.PIDESK_CATALOG_KEY = "sk-env";
		await saveModelProvider({
			id: "acme",
			baseUrl: base,
			api: "openai-completions",
			apiKey: "$PIDESK_CATALOG_KEY",
			models: [{ id: "placeholder" }],
		});
		await fetchProviderModels({ providerId: "acme", baseUrl: base, api: "openai-completions" });
		expect(seen[0]?.authorization).toBe("Bearer sk-env");

		await saveModelProvider({
			id: "acme",
			previousId: "acme",
			baseUrl: base,
			api: "openai-completions",
			apiKey: `!${JSON.stringify(process.execPath)} -e "process.stdout.write('sk-command')"`,
			models: [{ id: "placeholder" }],
		});
		await fetchProviderModels({ providerId: "acme", baseUrl: base, api: "openai-completions" });
		expect(seen[1]?.authorization).toBe("Bearer sk-command");
	});

	it("does not execute unsaved !command keys supplied directly in the request", async () => {
		await fetchProviderModels({
			baseUrl: base,
			api: "openai-completions",
			apiKey: `!${JSON.stringify(process.execPath)} -e "process.stdout.write('sk-should-not-run')"`,
		});
		expect(seen[0]?.authorization).toBeUndefined();
	});

	it("follows Anthropic pagination and sends the protocol headers", async () => {
		respond = (path) =>
			path.includes("after_id=claude-1")
				? { status: 200, body: JSON.stringify({ data: [{ id: "claude-2" }], has_more: false }) }
				: { status: 200, body: JSON.stringify({ data: [{ id: "claude-1" }], has_more: true, last_id: "claude-1" }) };
		const catalog = await fetchProviderModels({ baseUrl: base, api: "anthropic-messages", apiKey: "sk-a" });
		expect(catalog.models.map((model) => model.id)).toEqual(["claude-1", "claude-2"]);
		expect(seen[0]?.path).toBe("/v1/models?limit=1000");
		expect(seen[0]?.apiKey).toBe("sk-a");
		expect(seen[1]?.path).toBe("/v1/models?limit=1000&after_id=claude-1");
	});

	it("falls back to the root listing when the Anthropic path is missing", async () => {
		respond = (path) =>
			path === "/v1/models"
				? { status: 200, body: JSON.stringify({ data: [{ id: "qwen-x" }] }) }
				: { status: 404, body: "" };
		const catalog = await fetchProviderModels({
			baseUrl: `${origin}/apps/anthropic`,
			api: "anthropic-messages",
			apiKey: "sk-a",
		});
		expect(catalog.models.map((model) => model.id)).toEqual(["qwen-x"]);
		expect(seen.map((request) => request.path)).toEqual(["/apps/anthropic/v1/models?limit=1000", "/v1/models"]);
		expect(seen[1]?.authorization).toBe("Bearer sk-a");
	});

	it("lists from an explicit models URL without probing the base URL", async () => {
		respond = (path) =>
			path === "/catalog/models"
				? { status: 200, body: JSON.stringify({ data: [{ id: "model-a" }] }) }
				: { status: 404, body: "" };
		const catalog = await fetchProviderModels({
			baseUrl: `${origin}/apps/anthropic`,
			api: "anthropic-messages",
			catalogUrl: `${origin}/catalog/models`,
			apiKey: "sk-a",
		});
		expect(catalog.models.map((model) => model.id)).toEqual(["model-a"]);
		expect(seen.map((request) => request.path)).toEqual(["/catalog/models"]);
	});

	it("does not probe fallbacks when the endpoint refuses the key", async () => {
		respond = () => ({ status: 401, body: "{}" });
		await expect(fetchProviderModels({ baseUrl: base, api: "openai-completions", apiKey: "sk" })).rejects.toThrow(
			/401/,
		);
		expect(seen).toHaveLength(1);
	});

	it("reports the primary 404 when no location lists models", async () => {
		respond = () => ({ status: 404, body: "" });
		await expect(
			fetchProviderModels({ baseUrl: `${origin}/apps/anthropic`, api: "anthropic-messages" }),
		).rejects.toThrow(/404/);
		// The primary path plus the two derived alternatives.
		expect(seen).toHaveLength(3);
	});

	it("reports a refusal with the endpoint's own reason", async () => {
		respond = () => ({ status: 401, body: JSON.stringify({ error: { message: "invalid key" } }) });
		await expect(fetchProviderModels({ baseUrl: base, api: "openai-completions" })).rejects.toThrow(/401: invalid key/);
	});

	it("rejects an unusable base URL before any request", async () => {
		await expect(fetchProviderModels({ baseUrl: "api.acme.example", api: "openai-completions" })).rejects.toThrow(
			/http/,
		);
		await expect(
			fetchProviderModels({
				baseUrl: base,
				api: "openai-completions",
				catalogUrl: "api.acme.example/models",
			}),
		).rejects.toThrow(/models URL/);
		expect(seen).toEqual([]);
	});
});
