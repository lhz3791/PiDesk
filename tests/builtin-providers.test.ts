/**
 * Built-in providers: pi's shipped catalog grouped by provider, and the
 * credentials `pi auth` stores for them in `auth.json`.
 *
 * These providers are not part of `models.json`, so the settings screen lists
 * them in their own tab and the default model has to accept their models even
 * when no custom provider describes them.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { configuredBuiltinProviders, summarizeBuiltinCatalog } from "../src/shared/domain/builtin-providers";
import { listBuiltinProviders, saveModelProvider, setDefaultModel } from "../src/main/features/providers";
import type { ModelProviderInput } from "../src/shared/protocol/types";

type Raw = Record<string, unknown>;

function spec(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: "chat",
		id,
		name: id.toUpperCase(),
		api: "openai-codex-responses",
		provider: "openai-codex",
		baseUrl: "https://chatgpt.com/backend-api",
		input: ["text", "image"],
		reasoning: true,
		contextWindow: 272000,
		maxTokens: 128000,
		...extra,
	};
}

describe("built-in provider summaries", () => {
	it("groups chat models by provider, skipping non-chat entries and duplicates", () => {
		const catalog = summarizeBuiltinCatalog(
			[
				{
					"openai-codex-responses": {
						"chat:gpt-6.3-astra": spec("gpt-6.3-astra", { name: "GPT-6.3 Astra" }),
						"chat:gpt-6.3-astra-dup": spec("gpt-6.3-astra", { name: "Duplicate" }),
						"image:gpt-image": spec("gpt-image", { type: "image" }),
					},
				},
				{
					"openai-completions": {
						"chat:glm-5.3": spec("glm-5.3", { provider: "zai", name: "GLM-5.3" }),
					},
				},
			],
			{ "openai-codex": "OpenAI Codex", zai: "Z.AI" },
		);
		expect(catalog.map((entry) => [entry.id, entry.name])).toEqual([
			["openai-codex", "OpenAI Codex"],
			["zai", "Z.AI"],
		]);
		expect(catalog[0]).toMatchObject({
			baseUrl: "https://chatgpt.com/backend-api",
			api: "openai-codex-responses",
		});
		expect(catalog[0]!.models).toEqual([
			{
				id: "gpt-6.3-astra",
				name: "GPT-6.3 Astra",
				reasoning: true,
				input: ["text", "image"],
				contextWindow: 272000,
				maxTokens: 128000,
			},
		]);
	});

	it("keeps only catalog providers with a stored credential", () => {
		const catalog = summarizeBuiltinCatalog([
			{
				"openai-codex-responses": { "chat:gpt-6.3-astra": spec("gpt-6.3-astra") },
				"openai-completions": {
					"chat:claude": spec("claude", { provider: "anthropic" }),
					"chat:glm": spec("glm", { provider: "zai" }),
				},
			},
		]);
		const configured = configuredBuiltinProviders(catalog, {
			"openai-codex": { type: "oauth", access: "a", refresh: "r", expires: 1 },
			anthropic: { type: "api_key", key: "sk-ant" },
			zai: { type: "api_key", key: "" },
			// A custom endpoint key is not a built-in provider.
			bigmodel: { type: "api_key", key: "sk-custom" },
			openai: { type: "oauth", access: "a" },
		});
		expect(configured.map((entry) => [entry.id, entry.auth])).toEqual([
			["anthropic", "api_key"],
			["openai-codex", "oauth"],
		]);
	});
});

describe("built-in providers on disk", () => {
	let agentDir: string;
	let piDir: string;

	/** A scratch pi install with one built-in provider and its display name. */
	function fakePi(): string {
		const packageDir = join(piDir, "node_modules", "@earendil-works", "pi-coding-agent");
		mkdirSync(join(packageDir, "dist"), { recursive: true });
		const cli = join(packageDir, "dist", "cli.js");
		writeFileSync(cli, 'console.log("9.9.9");\n');
		const root = join(piDir, "node_modules", "@earendil-works", "pi-ai", "dist", "providers");
		mkdirSync(join(root, "data"), { recursive: true });
		writeFileSync(
			join(root, "openai-codex.js"),
			'export function openaiCodexProvider() {\n\treturn createProvider({\n\t\tid: "openai-codex",\n\t\tname: "OpenAI Codex",\n\t\tbaseUrl: "https://chatgpt.com/backend-api",\n\t});\n}\n',
		);
		writeFileSync(
			join(root, "data", "openai-codex.json"),
			JSON.stringify({
				"openai-codex-responses": {
					"chat:gpt-6.3-astra": spec("gpt-6.3-astra", { name: "GPT-6.3 Astra" }),
				},
			}),
		);
		return cli;
	}

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "pidesk-builtin-"));
		piDir = mkdtempSync(join(tmpdir(), "pidesk-builtin-pi-"));
		process.env.PI_AGENT_DIR = agentDir;
		process.env.PIDESK_CLI = fakePi();
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
		rmSync(piDir, { recursive: true, force: true });
		delete process.env.PI_AGENT_DIR;
		delete process.env.PIDESK_CLI;
	});

	const custom: ModelProviderInput = {
		id: "acme",
		baseUrl: "https://api.acme.example/v1",
		api: "openai-completions",
		models: [{ id: "acme-chat" }],
	};

	it("lists only built-in providers that have a CLI/OAuth credential", async () => {
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({
				"openai-codex": { type: "oauth", access: "a", refresh: "r", expires: 1 },
				bigmodel: { type: "api_key", key: "sk-custom" },
			}),
		);
		const providers = await listBuiltinProviders();
		expect(providers).toHaveLength(1);
		expect(providers[0]).toMatchObject({
			id: "openai-codex",
			name: "OpenAI Codex",
			auth: "oauth",
			baseUrl: "https://chatgpt.com/backend-api",
			api: "openai-codex-responses",
		});
		expect(providers[0]!.models.map((model) => model.id)).toEqual(["gpt-6.3-astra"]);
	});

	it("accepts a built-in model as the default and keeps it across custom edits", async () => {
		writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ "openai-codex": { type: "oauth", access: "a" } }));
		writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }));

		const chosen = await setDefaultModel({ provider: "openai-codex", id: "gpt-6.3-astra" });
		expect(chosen.defaultModel).toEqual({ provider: "openai-codex", id: "gpt-6.3-astra" });

		await saveModelProvider(custom);
		await saveModelProvider({ ...custom, previousId: "acme", name: "Acme" });
		const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as Raw;
		expect(settings).toMatchObject({ defaultProvider: "openai-codex", defaultModel: "gpt-6.3-astra" });

		await expect(setDefaultModel({ provider: "openai-codex", id: "missing" })).rejects.toThrow(/Unknown model/);
	});
});
