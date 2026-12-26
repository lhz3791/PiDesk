/**
 * Scoped models: pi's `enabledModels` patterns in settings.json, the pure
 * resolution mirror, and the model picker filtering to that subset.
 */
import { lstatSync, mkdtempSync, readFileSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	enabledModelsOf,
	parseAgentSettings,
	renameEnabledProvider,
	serializeAgentSettings,
} from "../src/shared/domain/agent-settings";
import {
	resolveEnabledModels,
	resolveModelScope,
	scopeModelKey,
	scopedModelKeys,
	splitScopePattern,
} from "../src/shared/domain/model-scope";
import {
	listModelProviders,
	piModelFavorites,
	saveModelProvider,
	setDefaultModel,
} from "../src/main/features/providers";
import { groupModelsByProvider, initialModelTab, modelsForScope } from "../src/renderer/src/features/models/model";
import { ModelFavorite } from "../src/renderer/src/features/models/components/ModelFavorite";
import { ModelScopeTabs } from "../src/renderer/src/features/models/components/ModelScopeTabs";
import type { ModelProviderInput, ModelSummary } from "../src/shared/protocol/types";

type Raw = Record<string, unknown>;

function model(provider: string, id: string, name = id): ModelSummary {
	return {
		id,
		name,
		provider,
		api: "test",
		reasoning: false,
		input: ["text"],
		contextWindow: 1000,
		maxTokens: 100,
	};
}

const models = [model("anthropic", "claude-sonnet", "Claude Sonnet"), model("openai", "gpt-5", "GPT-5")];
const settings = (raw: Raw) => parseAgentSettings("/tmp/settings.json", JSON.stringify(raw));
const withEnabledPatterns = (document: ReturnType<typeof settings>, patterns: string[]) => ({
	...document,
	exists: true,
	raw: { ...document.raw, enabledModels: patterns },
});

describe("settings.json enabledModels", () => {
	it("reads non-empty unique patterns and treats an absent or empty list as all", () => {
		expect(enabledModelsOf(settings({ enabledModels: ["anthropic/claude-*", "openai/gpt-5:high"] }))).toEqual([
			"anthropic/claude-*",
			"openai/gpt-5:high",
		]);
		expect(enabledModelsOf(settings({ enabledModels: [" ", 3, "a/*", "a/*"] }))).toEqual(["a/*"]);
		expect(enabledModelsOf(settings({}))).toBeUndefined();
		expect(enabledModelsOf(settings({ enabledModels: [] }))).toBeUndefined();
		expect(enabledModelsOf(settings({ enabledModels: "not-a-list" }))).toBeUndefined();
	});

	it("serializes the patterns back without touching the rest of the file", () => {
		const scoped = withEnabledPatterns(settings({ defaultModel: "a", theme: "dark" }), ["acme/one:high", "acme/*"]);
		expect(scoped.raw).toEqual({
			defaultModel: "a",
			theme: "dark",
			enabledModels: ["acme/one:high", "acme/*"],
		});
		expect(serializeAgentSettings(scoped.raw)).toContain('"enabledModels"');
	});

	it("follows a provider rename only in provider-qualified patterns", () => {
		const document = settings({ enabledModels: ["acme/one:high", "acme/*", "other/one", "one"] });
		expect(renameEnabledProvider(document, "acme", "acme2").raw.enabledModels).toEqual([
			"acme2/one:high",
			"acme2/*",
			"other/one",
			"one",
		]);
		expect(renameEnabledProvider(settings({ enabledModels: ["one"] }), "acme", "acme2").raw.enabledModels).toEqual([
			"one",
		]);
	});
});

describe("scope pattern resolution", () => {
	it("splits only known thinking levels from the end", () => {
		expect(splitScopePattern("anthropic/*:high")).toEqual({ base: "anthropic/*", thinkingLevel: "high" });
		expect(splitScopePattern("provider/model:max")).toEqual({
			base: "provider/model",
			thinkingLevel: "max",
		});
		expect(splitScopePattern("provider/model:unknown")).toEqual({ base: "provider/model:unknown" });
	});

	it("resolves exact provider/id, bare ids and globs in pattern order", () => {
		const all = [
			...models,
			model("openrouter", "anthropic/claude-opus", "Claude Opus"),
			model("local", "bracketed-model[1m]"),
		];
		const resolved = resolveModelScope(["openai/gpt-5", "anthropic/*", "bracketed-model[1m]"], all);
		// pi matches globs against both provider/id and bare id, so the slash in
		// openrouter's `anthropic/claude-opus` id also satisfies `anthropic/*`.
		expect(resolved.models.map(({ model }) => scopeModelKey(model))).toEqual([
			"openai/gpt-5",
			"anthropic/claude-sonnet",
			"openrouter/anthropic/claude-opus",
			"local/bracketed-model[1m]",
		]);
		expect(resolved.unmatched).toEqual([]);
		expect(resolved.models[1]!.thinkingLevel).toBeUndefined();
	});

	it("keeps the thinking suffix as metadata and records unmatched patterns", () => {
		const resolved = resolveModelScope(["anthropic/*:high", "nobody/*", "sonnet"], models);
		expect(resolved.models.map(({ model }) => scopeModelKey(model))).toEqual(["anthropic/claude-sonnet"]);
		expect(resolved.models[0]!.thinkingLevel).toBe("high");
		expect(resolved.unmatched).toEqual(["nobody/*"]);
	});

	it("deduplicates a model matched by several patterns and preserves first-match order", () => {
		const resolved = resolveModelScope(["openai/gpt-5", "*sonnet*", "anthropic/*"], models);
		expect(resolved.models.map(({ model }) => scopeModelKey(model))).toEqual([
			"openai/gpt-5",
			"anthropic/claude-sonnet",
		]);
	});

	it("treats an absent or empty pattern list as every model enabled", () => {
		const none = resolveEnabledModels(undefined, models);
		expect(none.allEnabled).toBe(true);
		expect(none.enabledKeys).toEqual(["anthropic/claude-sonnet", "openai/gpt-5"]);
		expect(resolveEnabledModels([], models).allEnabled).toBe(true);
		const scoped = resolveEnabledModels(["openai/*"], models);
		expect(scoped.allEnabled).toBe(false);
		expect(scoped.enabledKeys).toEqual(["openai/gpt-5"]);
	});
});

describe("model picker scope", () => {
	it("shows both tabs and selects the current model's list when the picker opens", () => {
		const keys = scopedModelKeys(["openai/*"], models);
		expect(initialModelTab(keys, models[1])).toBe("scoped");
		expect(initialModelTab(keys, models[0])).toBe("all");
		expect(initialModelTab(null, models[1])).toBe("all");
		expect(modelsForScope(models, keys, "all")).toBe(models);
		expect(modelsForScope(models, keys, "scoped")).toEqual([models[1]]);
		const markup = renderToStaticMarkup(
			createElement(ModelScopeTabs, { tab: "all", panelId: "models", onChange: () => {} }),
		);
		expect(markup).toContain('role="tablist"');
		expect(markup).toMatch(/aria-selected="false"[^>]*>常用模型/);
		expect(markup).toMatch(/aria-selected="true"[^>]*>全部模型/);
	});

	it("resolves the picker's scoped keys from pi's patterns and falls back when none match", () => {
		expect(scopedModelKeys(undefined, models)).toBeNull();
		expect(scopedModelKeys([], models)).toBeNull();
		expect(scopedModelKeys(["openai/*"], models)).toEqual(["openai/gpt-5"]);
		expect(scopedModelKeys(["anthropic/claude-sonnet"], models)).toEqual(["anthropic/claude-sonnet"]);
		// pi ignores an empty resolved scope, so the picker must show every model.
		expect(scopedModelKeys(["nobody/*"], models)).toBeNull();
	});

	it("lists only the scoped subset, or the full list when no scope is configured", () => {
		const keys = scopedModelKeys(["openai/*"], models);
		expect(modelsForScope(models, keys).map((entry) => entry.id)).toEqual(["gpt-5"]);
		expect(modelsForScope(models, null).map((entry) => entry.id)).toEqual(["claude-sonnet", "gpt-5"]);
		// The scoped list follows the pattern order, not the catalogue order.
		const ordered = scopedModelKeys(["openai/*", "anthropic/*"], models);
		expect(modelsForScope(models, ordered).map((entry) => entry.id)).toEqual(["gpt-5", "claude-sonnet"]);
	});
});

describe("scoped models on disk", () => {
	let agentDir: string;
	const provider: ModelProviderInput = {
		id: "acme",
		baseUrl: "https://api.acme.example/v1",
		api: "openai-completions",
		models: [{ id: "one", name: "One" }, { id: "two" }],
	};
	const readSettings = (): Raw => JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as Raw;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "pidesk-scoped-"));
		process.env.PI_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
		delete process.env.PI_AGENT_DIR;
	});

	it("writes and clears Pi stars, including the first and last favorite", async () => {
		const edit = { provider: "openai", id: "gpt-5", enabled: true };
		expect(await piModelFavorites(models)).toEqual([]);
		expect(await piModelFavorites(models, edit)).toEqual(["openai/gpt-5"]);
		expect(await piModelFavorites(models, edit)).toEqual(["openai/gpt-5"]);
		expect(readSettings()).toEqual({ enabledModels: ["openai/gpt-5"] });
		expect(await piModelFavorites(models)).toEqual(["openai/gpt-5"]);
		expect(await piModelFavorites(models, { ...edit, enabled: false })).toEqual([]);
		expect((await listModelProviders()).enabledModels).toBeUndefined();
	});

	it("removes a Pi star covered by overlapping rules without losing other matches or effort", async () => {
		const available = [...models, model("openai", "other")];
		const raw = { theme: "dark", defaultProvider: "anthropic", defaultModel: "claude-sonnet" };
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				...raw,
				enabledModels: ["unavailable/*", "gpt-5", "openai/*:high", "anthropic/*:low"],
			}),
		);
		const result = await piModelFavorites(available, { provider: "openai", id: "gpt-5", enabled: false });
		expect(result).toEqual(["openai/other", "anthropic/claude-sonnet"]);
		expect(readSettings()).toEqual({
			...raw,
			enabledModels: ["unavailable/*", "openai/other:high", "anthropic/*:low"],
		});
	});

	it("leaves malformed Pi scopes and unknown targets untouched", async () => {
		const edit = { provider: "invalid", id: "other", enabled: true };
		for (const enabledModels of [[], {}, ["a", 7]]) {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enabledModels }));
			await expect(piModelFavorites(models, edit)).rejects.toThrow();
			expect(readSettings()).toEqual({ enabledModels });
		}
	});

	it.skipIf(process.platform === "win32")("keeps a linked Pi settings file linked", async () => {
		const path = join(agentDir, "settings.json");
		const target = join(agentDir, "shared.json");
		writeFileSync(target, "{}");
		symlinkSync(target, path);
		await piModelFavorites(models, { provider: "openai", id: "gpt-5", enabled: true });
		expect(lstatSync(path).isSymbolicLink()).toBe(true);
		expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ enabledModels: ["openai/gpt-5"] });
	});

	it("keeps a new custom default selectable after reopening a scoped configuration", async () => {
		const original = { theme: "dark", enabledModels: ["openai/gpt-5:high", "other/*"] };
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify(original));
		await saveModelProvider(provider);
		expect(readSettings()).toEqual(original);

		const chosen = { provider: "acme", id: "one" };
		const enabledModels = [...original.enabledModels, "acme/one"];
		expect((await setDefaultModel(chosen)).enabledModels).toEqual(enabledModels);
		expect(readSettings()).toEqual({ ...original, defaultProvider: "acme", defaultModel: "one", enabledModels });

		const reopened = await listModelProviders();
		const available = [...models, model("acme", "one"), model("acme", "two")];
		const visible = modelsForScope(available, scopedModelKeys(reopened.enabledModels, available));
		expect(visible.map(scopeModelKey)).toEqual(["openai/gpt-5", "acme/one"]);
		expect((await setDefaultModel(chosen)).enabledModels).toEqual(enabledModels);
		expect((await setDefaultModel(null)).enabledModels).toEqual(enabledModels);
	});

	it.each([null, "acme/*:high", "one", "acme/one:max", "acme/{one,two}"])(
		"preserves an empty or already matching scope %j",
		async (pattern) => {
			const patterns = pattern ? [pattern] : [];
			await saveModelProvider(provider);
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: patterns }));
			await setDefaultModel({ provider: "acme", id: "one" });
			expect(readSettings().enabledModels).toEqual(patterns);
		},
	);

	it("repairs an existing default without treating an ambiguous prefix as an exact match", async () => {
		await saveModelProvider(provider);
		const enabledModels = ["openai/*", "acme/o"];
		const raw = { defaultProvider: "acme", defaultModel: "one", enabledModels };
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify(raw));
		const config = await listModelProviders();
		expect(readSettings()).toEqual(raw);
		await setDefaultModel(config.defaultModel!);
		expect(readSettings().enabledModels).toEqual([...enabledModels, "acme/one"]);
	});

	it("reads enabledModels from disk for the picker without rewriting settings", async () => {
		await saveModelProvider(provider);
		const raw = { theme: "dark", defaultModel: "one", enabledModels: ["acme/one:high", "acme/*"] };
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify(raw));
		const config = await listModelProviders();
		expect(config.enabledModels).toEqual(["acme/one:high", "acme/*"]);
		expect(readSettings()).toEqual(raw);
	});

	it("carries provider-qualified scope patterns through a provider rename", async () => {
		await saveModelProvider(provider);
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: ["acme/one", "acme/*", "two"] }));
		const renamed = await saveModelProvider({ ...provider, id: "acme2", previousId: "acme" });
		expect(renamed.enabledModels).toEqual(["acme2/one", "acme2/*", "two"]);
		expect(readSettings().enabledModels).toEqual(["acme2/one", "acme2/*", "two"]);
	});

	it("leaves an ordinary provider edit from rewriting scoped settings", async () => {
		await saveModelProvider(provider);
		const raw = { enabledModels: ["acme/one"] };
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify(raw));
		const before = JSON.stringify(readSettings());
		const saved = await saveModelProvider({ ...provider, previousId: "acme", name: "Acme" });
		expect(saved.enabledModels).toEqual(["acme/one"]);
		expect(JSON.stringify(readSettings())).toBe(before);
	});
});

describe("OpenCode favorites", () => {
	it("uses the same preferred models tab with a separate, accessible toggle for each model", () => {
		const tabs = renderToStaticMarkup(
			createElement(ModelScopeTabs, { tab: "scoped", panelId: "models", onChange: () => {} }),
		);
		expect(tabs).toMatch(/aria-selected="true"[^>]*>常用模型/);
		expect(tabs).toContain("全部模型");
		for (const selected of [true, false]) {
			const button = renderToStaticMarkup(
				createElement(ModelFavorite, {
					name: "Family Model",
					selected,
					saving: false,
					onToggle: () => {},
				}),
			);
			expect(button).toContain(`aria-pressed="${selected}"`);
			const label = selected ? "从常用模型中移除" : "加入常用模型";
			expect(button).toContain(`aria-label="${label} · Family Model"`);
			expect(button).toContain(`title="${label}"`);
		}
	});

	it("groups interleaved favorites once per provider without changing native order or qualified IDs", () => {
		const all = [
			model("a", "family/model:high"),
			model("b", "family/model:high"),
			model("a", "other"),
			model("c", "unused"),
		];
		const keys = ["a/other", "b/family/model:high", "a/family/model:high"];
		const rows = modelsForScope(all, keys);
		expect(groupModelsByProvider(rows).map(([provider, group]) => [provider, group.map(scopeModelKey)])).toEqual([
			["a", ["a/other", "a/family/model:high"]],
			["b", ["b/family/model:high"]],
		]);
		expect(rows.map(scopeModelKey)).toEqual(keys);
		expect(initialModelTab(keys, all[1])).toBe("scoped");
		expect(initialModelTab(keys, all[3])).toBe("all");
		expect(modelsForScope(all, keys, "all")).toEqual(all);
	});
});
