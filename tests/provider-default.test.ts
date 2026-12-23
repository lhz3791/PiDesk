/**
 * The default model: the pair pi keeps in `settings.json`, the screen that
 * awards it, and the edits that must not leave it naming a model that is gone.
 *
 * pi reads the pair when a process starts, so the contract that matters is the
 * file's content — a mark that wrote the wrong keys, or a rename that orphaned
 * them, would silently change what every later session runs on.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	defaultModelOf,
	parseAgentSettings,
	renameDefaultProvider,
	sameDefaultModel,
	serializeAgentSettings,
	withDefaultModel,
} from "../src/shared/domain/agent-settings";
import {
	deleteModelProvider,
	listModelProviders,
	saveModelProvider,
	setDefaultModel,
} from "../src/main/features/providers";
import { ProviderDefaultCard } from "../src/renderer/src/features/settings/components/ProviderDefaultCard";
import { ProviderRow } from "../src/renderer/src/features/settings/components/ProviderRow";
import {
	defaultModelName,
	isDefaultModel,
	providerOfDefault,
} from "../src/renderer/src/features/settings/lib/default-model";
import type { ModelProviderConfig, ModelProviderInput } from "../src/shared/protocol/types";

type Raw = Record<string, unknown>;

const provider: ModelProviderInput = {
	id: "acme",
	baseUrl: "https://api.acme.example/v1",
	api: "openai-completions",
	models: [{ id: "acme-chat", name: "Acme Chat", contextWindow: 128000 }, { id: "acme-mini" }],
};

function settings(raw: Raw) {
	return parseAgentSettings("/tmp/settings.json", JSON.stringify(raw));
}

describe("settings.json document", () => {
	it("reads the pair pi needs and ignores a half-written one", () => {
		expect(defaultModelOf(settings({ defaultProvider: "acme", defaultModel: "acme-chat" }))).toEqual({
			provider: "acme",
			id: "acme-chat",
		});
		expect(defaultModelOf(settings({ defaultProvider: "acme" }))).toBeUndefined();
		expect(defaultModelOf(settings({ defaultModel: "acme-chat" }))).toBeUndefined();
		expect(defaultModelOf(settings({ defaultProvider: " ", defaultModel: "acme-chat" }))).toBeUndefined();
	});

	it("writes and clears both halves, keeping every other setting", () => {
		const document = settings({ defaultThinkingLevel: "max", compaction: { enabled: true }, packages: [] });
		const next = withDefaultModel(document, { provider: "acme", id: "acme-chat" });
		expect(next.raw).toEqual({
			defaultThinkingLevel: "max",
			compaction: { enabled: true },
			packages: [],
			defaultProvider: "acme",
			defaultModel: "acme-chat",
		});
		const cleared = withDefaultModel(next, null);
		expect(cleared.raw).toEqual({ defaultThinkingLevel: "max", compaction: { enabled: true }, packages: [] });
		expect(serializeAgentSettings(cleared.raw).endsWith("\n")).toBe(true);
	});

	it("follows a rename only when the default named that provider", () => {
		const document = settings({ defaultProvider: "acme", defaultModel: "acme-chat" });
		expect(defaultModelOf(renameDefaultProvider(document, "acme", "acme2"))).toEqual({
			provider: "acme2",
			id: "acme-chat",
		});
		expect(renameDefaultProvider(document, "other", "acme2")).toBe(document);
	});

	it("accepts the BOM pi strips and reports a corrupt file instead of replacing it", () => {
		expect(
			defaultModelOf(parseAgentSettings("/tmp/settings.json", '\uFEFF{"defaultProvider":"a","defaultModel":"b"}')),
		).toEqual({ provider: "a", id: "b" });
		expect(parseAgentSettings("/tmp/settings.json", undefined)).toEqual({
			path: "/tmp/settings.json",
			exists: false,
			raw: {},
		});
		expect(() => parseAgentSettings("/tmp/settings.json", "{")).toThrow(/not valid JSON/);
		expect(() => parseAgentSettings("/tmp/settings.json", "[]")).toThrow(/JSON object/);
	});

	it("compares references by value, so an absent default is not a model", () => {
		expect(sameDefaultModel({ provider: "a", id: "b" }, { provider: "a", id: "b" })).toBe(true);
		expect(sameDefaultModel({ provider: "a", id: "b" }, { provider: "a", id: "c" })).toBe(false);
		expect(sameDefaultModel(undefined, undefined)).toBe(true);
		expect(sameDefaultModel(undefined, { provider: "a", id: "b" })).toBe(false);
	});
});

describe("the default model on disk", () => {
	let agentDir: string;

	const readSettings = (): Raw => JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as Raw;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "pidesk-default-"));
		process.env.PI_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
		delete process.env.PI_AGENT_DIR;
	});

	it("writes the pair beside the endpoints, privately, and reads it back", async () => {
		await saveModelProvider(provider);
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ defaultThinkingLevel: "max", compaction: { enabled: true } }),
		);

		const config = await setDefaultModel({ provider: "acme", id: "acme-chat" });
		expect(config.defaultModel).toEqual({ provider: "acme", id: "acme-chat" });
		expect(config.settingsPath).toBe(join(agentDir, "settings.json"));
		expect(readSettings()).toEqual({
			defaultThinkingLevel: "max",
			compaction: { enabled: true },
			defaultProvider: "acme",
			defaultModel: "acme-chat",
		});
		if (process.platform !== "win32") expect(statSync(join(agentDir, "settings.json")).mode & 0o777).toBe(0o600);
		expect((await listModelProviders()).defaultModel).toEqual({ provider: "acme", id: "acme-chat" });
	});

	it("clears both halves, and refuses a model the endpoints do not describe", async () => {
		await saveModelProvider(provider);
		await setDefaultModel({ provider: "acme", id: "acme-chat" });

		await expect(setDefaultModel({ provider: "acme", id: "gone" })).rejects.toThrow(/Unknown model/);
		await expect(setDefaultModel({ provider: "nope", id: "acme-chat" })).rejects.toThrow(/Unknown model/);
		// A refused award leaves the saved one alone.
		expect(readSettings()).toMatchObject({ defaultProvider: "acme", defaultModel: "acme-chat" });

		const cleared = await setDefaultModel(null);
		expect(cleared.defaultModel).toBeUndefined();
		expect(readSettings().defaultProvider).toBeUndefined();
		expect(readSettings().defaultModel).toBeUndefined();
	});

	it("carries the default through a provider rename", async () => {
		await saveModelProvider(provider);
		await setDefaultModel({ provider: "acme", id: "acme-chat" });
		const renamed = await saveModelProvider({ ...provider, id: "acme2", previousId: "acme" });
		expect(renamed.defaultModel).toEqual({ provider: "acme2", id: "acme-chat" });
		expect(readSettings()).toMatchObject({ defaultProvider: "acme2", defaultModel: "acme-chat" });
	});

	it("drops a default whose provider or model an edit removed", async () => {
		await saveModelProvider(provider);
		await setDefaultModel({ provider: "acme", id: "acme-mini" });

		const trimmed = await saveModelProvider({
			...provider,
			previousId: "acme",
			models: [{ id: "acme-chat" }],
		});
		expect(trimmed.defaultModel).toBeUndefined();
		expect(readSettings().defaultProvider).toBeUndefined();

		await setDefaultModel({ provider: "acme", id: "acme-chat" });
		const removed = await deleteModelProvider("acme");
		expect(removed.defaultModel).toBeUndefined();
		expect(readSettings()).toEqual({});
	});

	it("leaves settings.json untouched by an ordinary save", async () => {
		await saveModelProvider(provider);
		const before = JSON.stringify({ theme: "dark", defaultProvider: "acme", defaultModel: "acme-chat" });
		writeFileSync(join(agentDir, "settings.json"), before);
		const saved = await saveModelProvider({ ...provider, previousId: "acme", name: "Acme" });
		expect(saved.defaultModel).toEqual({ provider: "acme", id: "acme-chat" });
		expect(readFileSync(join(agentDir, "settings.json"), "utf8")).toBe(before);
	});

	it("reports a corrupt settings file instead of overwriting it", async () => {
		await saveModelProvider(provider);
		writeFileSync(join(agentDir, "settings.json"), "{ oops");
		await expect(listModelProviders()).rejects.toThrow(/not valid JSON/);
		await expect(setDefaultModel({ provider: "acme", id: "acme-chat" })).rejects.toThrow(/not valid JSON/);
		expect(readFileSync(join(agentDir, "settings.json"), "utf8")).toBe("{ oops");
	});
});

describe("default model rows", () => {
	const config: ModelProviderConfig = {
		path: "/tmp/models.json",
		settingsPath: "/tmp/settings.json",
		exists: true,
		providers: [
			{
				id: "acme",
				name: "Acme",
				baseUrl: "https://api.acme.example/v1",
				api: "openai-completions",
				authHeader: false,
				hasKey: true,
				models: [
					{ id: "acme-chat", name: "Acme Chat", reasoning: true, input: ["text", "image"], contextWindow: 128000 },
					{ id: "acme-mini", reasoning: false, input: ["text"] },
				],
			},
		],
		defaultModel: { provider: "acme", id: "acme-chat" },
	};

	const card = (next: Partial<Parameters<typeof ProviderDefaultCard>[0]> = {}) =>
		renderToStaticMarkup(
			createElement(ProviderDefaultCard, {
				config,
				busy: false,
				offered: true,
				onApply: async () => {},
				onChoose: () => {},
				...next,
			}),
		);

	it("names the default by its display name, and by reference when nothing lists it", () => {
		expect(defaultModelName(config.providers, { provider: "acme", id: "acme-chat" })).toBe("Acme Chat");
		expect(defaultModelName(config.providers, { provider: "acme", id: "acme-mini" })).toBe("acme-mini");
		expect(defaultModelName(config.providers, { provider: "anthropic", id: "claude" })).toBe("claude");
		expect(providerOfDefault(config.providers, config.defaultModel)?.id).toBe("acme");
		expect(providerOfDefault(config.providers, undefined)).toBeUndefined();
		expect(isDefaultModel(config.defaultModel, "acme", "acme-chat")).toBe(true);
		expect(isDefaultModel(config.defaultModel, "acme", "acme-mini")).toBe(false);
		expect(isDefaultModel(undefined, "acme", "acme-chat")).toBe(false);
	});

	it("marks the chosen model's check as pressed and the others as offered", () => {
		const markup = renderToStaticMarkup(
			createElement(ProviderRow, {
				provider: config.providers[0]!,
				defaultModel: config.defaultModel,
				expanded: true,
				busy: false,
				pendingDelete: false,
				onToggle: () => {},
				onEdit: () => {},
				onAskDelete: () => {},
				onConfirmDelete: () => {},
				onCancelDelete: () => {},
				onChoose: () => {},
			}),
		);
		expect(markup).toContain('aria-checked="true"');
		expect(markup).toContain('aria-checked="false"');
		expect(markup).toContain('data-default="true"');
		// The check's words live in its labels: one offers the default, the other takes it back.
		expect(markup).toContain("取消默认模型");
		expect(markup).toContain("设为默认模型");
		expect(markup).toContain("Acme Chat");
		expect(markup).toContain("acme-mini");
		expect(markup).toContain("128k 上下文");
	});

	it("folds the models away until the provider is opened", () => {
		const markup = renderToStaticMarkup(
			createElement(ProviderRow, {
				provider: config.providers[0]!,
				defaultModel: config.defaultModel,
				expanded: false,
				busy: false,
				pendingDelete: false,
				onToggle: () => {},
				onEdit: () => {},
				onAskDelete: () => {},
				onConfirmDelete: () => {},
				onCancelDelete: () => {},
				onChoose: () => {},
			}),
		);
		expect(markup).toContain('aria-expanded="false"');
		expect(markup).not.toContain("provider-model-row");
		expect(markup).toContain("2 个模型");
	});

	it("states the default once and offers the open session only when pi has the model", () => {
		const offered = card();
		expect(offered).not.toContain("provider-default-hint");
		// The provider rides on the label line; the value is the model's own name,
		// which is the half a narrow screen must not ellipsise away.
		expect(offered).toContain("默认模型");
		expect(offered).toContain(" · Acme");
		expect(offered).toContain(">Acme Chat<");
		expect(offered).toContain("用于当前会话");
		expect(offered).toContain('data-set="true"');

		const running = card({ sessionModel: { provider: "acme", id: "acme-chat" } });
		expect(running).toContain("当前会话在用");
		expect(running).not.toContain("用于当前会话");

		// Another model is running: the default is still worth switching to.
		const other = card({ sessionModel: { provider: "acme", id: "acme-mini" } });
		expect(other).toContain("用于当前会话");
		expect(other).not.toContain("当前会话在用");

		// A default pi cannot serve (no key, or a provider it never loaded) is still
		// named, but it cannot be handed to the open conversation.
		const unavailable = card({ offered: false });
		expect(unavailable).toContain(">Acme Chat<");
		expect(unavailable).not.toContain("用于当前会话");
	});

	it("says what pi does without a default, and names a built-in one by reference", () => {
		const empty = card({ config: { ...config, defaultModel: undefined } });
		expect(empty).toContain('data-set="false"');
		expect(empty).toContain("未设置");
		expect(empty).not.toContain("provider-default-hint");
		expect(empty).not.toContain("清除默认模型");

		const builtin = card({ config: { ...config, defaultModel: { provider: "anthropic", id: "claude-sonnet" } } });
		expect(builtin).toContain(" · anthropic");
		expect(builtin).toContain(">claude-sonnet<");
	});

	it("offers to enable a previously excluded default and distinguishes a missing RPC model", () => {
		const excluded = card({ config: { ...config, enabledModels: ["other/*"] } });
		expect(excluded).toContain("加入已启用列表");
		expect(excluded).toContain("新会话可能会使用其他模型");
		expect(excluded).toContain("用于当前会话");
		expect(card({ config: { ...config, enabledModels: ["acme/*"] } })).not.toContain("加入已启用列表");
		const missing = card({ offered: false, sessionModel: { provider: "other", id: "chat" } });
		expect(missing).toContain("请检查供应商配置和凭据");
	});
});
