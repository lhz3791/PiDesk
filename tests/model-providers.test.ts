/**
 * Model providers: the `models.json` format pi reads, the edits the form
 * performs, the credential that lives beside it, and the local round trip.
 *
 * The remote path uses the same document logic, so these assertions cover the
 * meaning of an edit on both hosts.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ModelProviderInput } from "../src/shared/protocol/types";
import {
	applyModelProvider,
	parseModelsDocument,
	removeModelProvider,
	summarizeModelsDocument,
	withSchema,
} from "../src/shared/domain/model-providers";
import { parseAuth, serializeAuth, storedApiKey, withApiKey } from "../src/main/features/providers/auth";
import {
	deleteModelProvider,
	listModelProviders,
	localModelsPath,
	saveModelProvider,
} from "../src/main/features/providers";
import { isTokenCount, modelInput } from "../src/renderer/src/features/settings/lib/provider-form";

const provider: ModelProviderInput = {
	id: "acme",
	baseUrl: "https://api.acme.example/v1",
	api: "openai-completions",
	models: [{ id: "acme-chat", contextWindow: 128000, maxTokens: 8192 }],
};

function document(providers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
	return parseModelsDocument("/tmp/models.json", JSON.stringify({ ...extra, providers }));
}

type Raw = Record<string, unknown>;

function entry(next: { document: { raw: Raw } }, id: string): Raw {
	return (next.document.raw.providers as Record<string, Raw>)[id]!;
}

describe("models.json document", () => {
	it("summarizes providers with their models", () => {
		const config = summarizeModelsDocument(
			document({
				zeta: { baseUrl: "https://z/v1", api: "anthropic-messages", models: [{ id: "z1", reasoning: true }] },
				acme: { name: "Acme", baseUrl: "https://a/v1", api: "openai-responses", models: [{ id: "a1" }] },
			}),
		);
		expect(config.providers.map((entry) => entry.id)).toEqual(["acme", "zeta"]);
		expect(config.providers[0]).toMatchObject({ name: "Acme", api: "openai-responses", authHeader: false });
		expect(config.providers[0]!.models[0]).toEqual({ id: "a1", reasoning: false, input: ["text"] });
		expect(config.providers[1]!.models[0]).toMatchObject({ reasoning: true, input: ["text"] });
	});

	it("reports a corrupt file instead of replacing it", () => {
		expect(() => parseModelsDocument("/tmp/models.json", "{")).toThrow(/not valid JSON/);
		expect(() => parseModelsDocument("/tmp/models.json", "{}", true)).not.toThrow();
		expect(() => parseModelsDocument("/tmp/models.json", JSON.stringify({ providers: [] }))).toThrow(
			/must be an object/,
		);
	});

	it("accepts the comments and BOM pi tolerates in its own reader", () => {
		const source = `\uFEFF{
			// the endpoint
			"providers": { "acme": { "baseUrl": "https://a/v1", "api": "openai-completions", "models": [{"id": "x"}] } },
			/* trailing */
		}`;
		expect(summarizeModelsDocument(parseModelsDocument("/tmp/models.json", source)).providers).toHaveLength(1);
	});

	it("creates an entry with only the fields the form filled", () => {
		const next = applyModelProvider(document({}), provider);
		expect(entry(next, "acme")).toEqual({
			baseUrl: "https://api.acme.example/v1",
			api: "openai-completions",
			models: [{ id: "acme-chat", reasoning: false, contextWindow: 128000, maxTokens: 8192 }],
		});
	});

	it("marks the file for pi's schema only when it writes a new one", () => {
		const created = applyModelProvider(document({}), provider);
		expect(withSchema(created.document.raw).$schema).toBe("https://pi.dev/schemas/models.schema.json");
		const own = withSchema({ $schema: "custom.json", providers: {} });
		expect(own.$schema).toBe("custom.json");
	});

	it("keeps fields the form does not edit", () => {
		const next = applyModelProvider(
			document({
				acme: {
					baseUrl: "https://old/v1",
					api: "openai-responses",
					compat: { supportsStore: false },
					modelOverrides: { "acme-chat": { name: "Renamed" } },
					models: [{ id: "acme-chat", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
				},
			}),
			{ ...provider, previousId: "acme", name: "Acme", authHeader: true },
		);
		const saved = entry(next, "acme");
		expect(saved).toMatchObject({
			name: "Acme",
			baseUrl: "https://api.acme.example/v1",
			authHeader: true,
			compat: { supportsStore: false },
			modelOverrides: { "acme-chat": { name: "Renamed" } },
		});
		expect((saved.models as Raw[])[0]).toMatchObject({ id: "acme-chat", cost: { input: 1, output: 2 } });
	});

	it("moves the entry when the provider is renamed", () => {
		const next = applyModelProvider(document({ acme: { baseUrl: "https://a/v1", api: "openai-completions" } }), {
			...provider,
			id: "acme2",
			previousId: "acme",
		});
		const providers = next.document.raw.providers as Record<string, unknown>;
		expect(providers.acme).toBeUndefined();
		expect(providers.acme2).toMatchObject({ baseUrl: "https://api.acme.example/v1" });
	});

	it("never writes a literal key into the document, but keeps a resolved one", () => {
		const literal = applyModelProvider(document({}), { ...provider, apiKey: "sk-secret" });
		expect(literal.plainKey).toBe("sk-secret");
		expect(entry(literal, "acme").apiKey).toBeUndefined();

		const env = applyModelProvider(document({}), { ...provider, apiKey: "$ACME_KEY" });
		expect(env.plainKey).toBeUndefined();
		expect(env.configKey).toBe("$ACME_KEY");
		expect(entry(env, "acme").apiKey).toBe("$ACME_KEY");

		// Re-saving an existing provider without a key keeps the document's value.
		const kept = applyModelProvider(env.document, { ...provider, previousId: "acme" });
		expect(entry(kept, "acme").apiKey).toBe("$ACME_KEY");
	});

	it("rejects a provider pi cannot use", () => {
		expect(() => applyModelProvider(document({}), { ...provider, id: "" })).toThrow(/letters, digits/);
		expect(() => applyModelProvider(document({}), { ...provider, id: "bad id" })).toThrow(/letters, digits/);
		expect(() => applyModelProvider(document({}), { ...provider, baseUrl: "api.example.com" })).toThrow(/http/);
		expect(() => applyModelProvider(document({}), { ...provider, models: [] })).toThrow(/at least one model/);
		expect(() =>
			applyModelProvider(document({}), {
				...provider,
				models: [{ id: "a" }, { id: "a" }],
			}),
		).toThrow(/Duplicate model/);
		expect(() => applyModelProvider(document({}), { ...provider, models: [{ id: "a", contextWindow: -1 }] })).toThrow(
			/positive/,
		);
		expect(() =>
			applyModelProvider(document({}), { ...provider, api: "not-an-api" as ModelProviderInput["api"] }),
		).toThrow(/API/);
	});

	it("rejects a second provider under an id that already exists", () => {
		const existing = document({ acme: { baseUrl: "https://a/v1", models: [{ id: "x" }] } });
		expect(() => applyModelProvider(existing, provider)).toThrow(/already exists/);
	});

	it("removes a provider and leaves the rest alone", () => {
		const next = removeModelProvider(document({ a: { baseUrl: "https://a/v1" }, b: { baseUrl: "https://b/v1" } }), "a");
		expect(Object.keys(next.raw.providers as object)).toEqual(["b"]);
		expect(() => removeModelProvider(next, "missing")).toThrow(/Unknown model provider/);
	});
});

describe("auth.json credentials", () => {
	it("sets, moves and removes one provider's key without touching another", () => {
		const first = withApiKey(parseAuth("{}"), "acme", "sk-1");
		const second = withApiKey(first, "other", "sk-2");
		expect(storedApiKey(second, "acme")).toBe("sk-1");
		expect(storedApiKey(second, "other")).toBe("sk-2");
		expect(storedApiKey(withApiKey(second, "acme", null), "acme")).toBeUndefined();
		expect(serializeAuth(second)).toContain('"type": "api_key"');
	});

	it("keeps OAuth sessions and other fields intact", () => {
		const entries = parseAuth(JSON.stringify({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } }));
		const next = withApiKey(entries, "acme", "sk");
		expect(next.anthropic).toEqual({ type: "oauth", access: "a", refresh: "r", expires: 1 });
		expect(storedApiKey(next, "anthropic")).toBeUndefined();
	});

	it("reports a corrupt credential file instead of overwriting it", () => {
		expect(() => parseAuth("{")).toThrow(/not valid JSON/);
		expect(() => parseAuth("[]")).toThrow(/JSON object/);
		expect(parseAuth(undefined)).toEqual({});
	});
});

describe("model provider files", () => {
	let agentDir: string;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "pidesk-providers-"));
		process.env.PI_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
		delete process.env.PI_AGENT_DIR;
	});

	it("starts empty before either file exists", async () => {
		const config = await listModelProviders();
		expect(config).toEqual({
			path: join(agentDir, "models.json"),
			exists: false,
			providers: [],
			settingsPath: join(agentDir, "settings.json"),
		});
		expect(localModelsPath()).toBe(join(agentDir, "models.json"));
	});

	it("writes the endpoint and puts a literal key in auth.json", async () => {
		const saved = await saveModelProvider({ ...provider, apiKey: "sk-secret" });
		expect(saved.providers).toHaveLength(1);
		expect(saved.providers[0]).toMatchObject({ id: "acme", hasKey: true, api: "openai-completions" });

		const models = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8")) as Raw;
		const acme = (models.providers as Record<string, Raw>).acme!;
		expect(acme.apiKey).toBeUndefined();
		expect(models.$schema).toBe("https://pi.dev/schemas/models.schema.json");
		expect(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"))).toEqual({
			acme: { type: "api_key", key: "sk-secret" },
		});
		// The key is a secret: the file must not be readable by anyone else on POSIX.
		if (process.platform !== "win32") {
			expect(statSync(join(agentDir, "auth.json")).mode & 0o777).toBe(0o600);
			expect(statSync(join(agentDir, "models.json")).mode & 0o777).toBe(0o600);
		}
	});

	it("moves the key with a renamed provider and drops it on delete", async () => {
		await saveModelProvider({ ...provider, apiKey: "sk-secret" });
		await saveModelProvider({ ...provider, id: "acme2", previousId: "acme" });

		const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) as Raw;
		expect(auth.acme).toBeUndefined();
		expect(auth.acme2).toEqual({ type: "api_key", key: "sk-secret" });
		const models = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8")) as Raw;
		expect(Object.keys(models.providers as object)).toEqual(["acme2"]);

		const removed = await deleteModelProvider("acme2");
		expect(removed.providers).toEqual([]);
		expect(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"))).toEqual({});
		expect(existsSync(join(agentDir, "models.json"))).toBe(true);
	});

	it("keeps a stored key when the form was left empty", async () => {
		await saveModelProvider({ ...provider, apiKey: "sk-secret" });
		const saved = await saveModelProvider({ ...provider, previousId: "acme", name: "Acme" });
		expect(saved.providers[0]).toMatchObject({ name: "Acme", hasKey: true });
		expect(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"))).toEqual({
			acme: { type: "api_key", key: "sk-secret" },
		});
	});

	it("keeps unrelated top-level keys and credentials when saving", async () => {
		writeFileSync(join(agentDir, "models.json"), JSON.stringify({ version: 2, providers: {} }));
		writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "x" } }));
		await saveModelProvider({ ...provider, apiKey: "sk-secret" });
		const models = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8")) as Raw;
		expect(models.version).toBe(2);
		expect(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"))).toMatchObject({
			anthropic: { type: "api_key", key: "x" },
			acme: { type: "api_key", key: "sk-secret" },
		});
	});
});

describe("provider form helpers", () => {
	it("turns a draft into the model entry, omitting blank numbers", () => {
		expect(modelInput({ id: " m ", name: "", reasoning: true, image: true, contextWindow: "", maxTokens: "" })).toEqual(
			{
				id: "m",
				reasoning: true,
				input: ["text", "image"],
			},
		);
		expect(
			modelInput({ id: "  ", name: "", reasoning: false, image: false, contextWindow: "", maxTokens: "" }),
		).toBeNull();
	});

	it("rejects token counts a JSON file would carry as NaN", () => {
		expect(isTokenCount("")).toBe(true);
		expect(isTokenCount("128000")).toBe(true);
		expect(isTokenCount("12.5")).toBe(false);
		expect(isTokenCount("-1")).toBe(false);
		expect(isTokenCount("lots")).toBe(false);
	});
});
