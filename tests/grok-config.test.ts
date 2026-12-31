import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteGrokMcp, listGrokMcp, saveGrokMcp, setGrokMcpEnabled } from "../src/main/features/mcp/grok";
import {
	deleteGrokProvider,
	listGrokProviders,
	readGrokProviderApiKey,
	saveGrokProvider,
	setGrokDefaultModel,
} from "../src/main/features/providers/grok";

describe("Grok Build config.toml adapters", () => {
	let dir: string;
	let configPath: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pidesk-grok-cfg-"));
		configPath = join(dir, "config.toml");
		writeFileSync(
			configPath,
			[
				"# User Grok settings",
				"[cli]",
				'channel = "unified"',
				"",
				"[models]",
				'default = "grok-4.7"',
				"temperature = 0.7",
				"",
			].join("\n"),
		);
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("manages stdio and HTTP MCP servers losslessly while preserving unrelated sections", () => {
		expect(listGrokMcp(configPath)).toEqual({ path: configPath, exists: true, servers: [] });

		const afterStdio = saveGrokMcp(
			{
				name: "fs",
				transport: "stdio",
				command: "npx",
				args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
				env: { DEBUG: "1" },
			},
			configPath,
		);
		expect(afterStdio.servers).toEqual([
			{
				name: "fs",
				enabled: true,
				transport: "stdio",
				exposure: "direct",
				command: "npx",
				args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
				env: { DEBUG: "1" },
			},
		]);

		const afterHttp = saveGrokMcp(
			{
				name: "sentry",
				transport: "http",
				url: "https://mcp.sentry.dev/mcp",
				headers: { Authorization: "Bearer tok" },
			},
			configPath,
		);
		expect(afterHttp.servers.map((s) => s.name)).toEqual(["fs", "sentry"]);
		expect(afterHttp.servers[1]).toMatchObject({
			transport: "http",
			url: "https://mcp.sentry.dev/mcp",
			headers: { Authorization: "Bearer tok" },
		});

		const disabled = setGrokMcpEnabled("sentry", false, configPath);
		expect(disabled.servers.find((s) => s.name === "sentry")?.enabled).toBe(false);

		const afterDelete = deleteGrokMcp("fs", configPath);
		expect(afterDelete.servers.map((s) => s.name)).toEqual(["sentry"]);

		const raw = readFileSync(configPath, "utf8");
		expect(raw).toContain("# User Grok settings");
		expect(raw).toContain('channel = "unified"');
		expect(raw).toContain("temperature = 0.7");
		expect(raw).toContain("[mcp_servers.sentry]");
		expect(raw).toContain('Authorization = "Bearer tok"');
		expect(raw).not.toContain("[mcp_servers.fs]");
	});

	it("manages custom providers, models, API keys, and default model in config.toml", () => {
		const initial = listGrokProviders(configPath);
		expect(initial.defaultModel).toEqual({ provider: "grok", id: "grok-4.7" });
		expect(initial.providers).toEqual([]);

		const added = saveGrokProvider(
			{
				id: "gateway",
				baseUrl: "https://gateway.example/v1",
				api: "anthropic-messages",
				apiKey: "sk-ant-secret",
				authHeader: false,
				models: [
					{
						id: "claude-sonnet-4-6",
						name: "Claude Sonnet",
						reasoning: true,
						input: ["text", "image"],
						contextWindow: 200000,
						maxTokens: 8192,
					},
				],
			},
			configPath,
		);
		expect(added.providers).toHaveLength(1);
		expect(added.providers[0]).toMatchObject({
			id: "gateway",
			baseUrl: "https://gateway.example/v1",
			api: "anthropic-messages",
			hasKey: true,
			models: [
				{
					id: "claude-sonnet-4-6",
					name: "Claude Sonnet",
					contextWindow: 200000,
					maxTokens: 8192,
				},
			],
		});
		expect(readGrokProviderApiKey("gateway", configPath)).toBe("sk-ant-secret");

		const withDefault = setGrokDefaultModel({ provider: "gateway", id: "claude-sonnet-4-6" }, configPath);
		expect(withDefault.defaultModel).toEqual({ provider: "gateway", id: "claude-sonnet-4-6" });

		const raw = readFileSync(configPath, "utf8");
		expect(raw).toContain('api_backend = "messages"');
		expect(raw).toContain("temperature = 0.7");
		expect(raw).toContain('default = "claude-sonnet-4-6"');

		const removed = deleteGrokProvider("gateway", configPath);
		expect(removed.providers).toEqual([]);
		expect(removed.defaultModel).toBeUndefined();
		expect(readFileSync(configPath, "utf8")).toContain("temperature = 0.7");
	});

	it("rejects unsupported Google Generative AI backend for Grok Build", () => {
		expect(() =>
			saveGrokProvider(
				{
					id: "google",
					baseUrl: "https://generativelanguage.googleapis.com/v1beta",
					api: "google-generative-ai",
					models: [{ id: "gemini-2.5-flash" }],
				},
				configPath,
			),
		).toThrow(/Grok Build supports/);
	});
});
