import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteCodexMcp, listCodexMcp, saveCodexMcp, setCodexMcpEnabled } from "../src/main/features/mcp/codex";
import {
	deleteCodexProvider,
	listCodexProviders,
	readCodexProviderApiKey,
	saveCodexProvider,
	setCodexDefaultModel,
} from "../src/main/features/providers/codex";
import { getTable, parseCodexToml } from "../src/main/platform/codex-toml";

const SAMPLE_TOML = `# User config header
model = "gpt-6.3-astra"
model_reasoning_effort = "high"
service_tier = "fast"

[marketplaces.official]
source = "https://example.com/market"

[plugins."my-plugin"]
enabled = true

[desktop]
theme = "dark"

[projects."/home/user/repo"]
trust_level = "trusted"

[mcp_servers.node_repl]
command = "node"
args = []
env_vars = ["FOO", "BAR"]
startup_timeout_sec = 30

[mcp_servers.node_repl.env]
NODE_ENV = "production"

[tui]
mouse = true
`;

describe("Codex config.toml adapters", () => {
	let dir: string;
	let configPath: string;
	let cachePath: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pidesk-codex-test-"));
		configPath = join(dir, "config.toml");
		cachePath = join(dir, "codex-provider-models.json");
		writeFileSync(configPath, SAMPLE_TOML, "utf8");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("parses complex TOML tables and preserves unrelated sections byte-for-byte", () => {
		const doc = parseCodexToml(SAMPLE_TOML);
		expect(doc.root.model).toBe("gpt-6.3-astra");
		expect(getTable(doc, ["projects", "/home/user/repo"])?.trust_level).toBe("trusted");
		expect(getTable(doc, ["mcp_servers", "node_repl", "env"])?.NODE_ENV).toBe("production");

		const listed = listCodexMcp(configPath);
		expect(listed.servers).toHaveLength(1);
		expect(listed.servers[0]?.name).toBe("node_repl");
		expect(listed.servers[0]?.timeout).toBe(30);

		const afterSave = saveCodexMcp(
			{
				name: "search",
				transport: "http",
				url: "https://mcp.example.com/v1",
				headers: { Authorization: "Bearer tok" },
				enabled: true,
			},
			configPath,
		);
		expect(afterSave.servers.map((s) => s.name)).toEqual(["node_repl", "search"]);

		const raw = readFileSync(configPath, "utf8");
		expect(raw).toContain("# User config header");
		expect(raw).toContain("[marketplaces.official]");
		expect(raw).toContain('[plugins."my-plugin"]');
		expect(raw).toContain("[desktop]");
		expect(raw).toContain('[projects."/home/user/repo"]');
		expect(raw).toContain("[tui]");
		expect(raw).toContain('NODE_ENV = "production"');
	});

	it("supports full MCP CRUD while preserving node_repl metadata", () => {
		saveCodexMcp(
			{
				name: "node_repl",
				previousName: "node_repl",
				transport: "stdio",
				command: "node",
				args: ["--experimental"],
				env: { NODE_ENV: "test" },
				enabled: true,
			},
			configPath,
		);
		const doc = parseCodexToml(readFileSync(configPath, "utf8"));
		const nodeRepl = getTable(doc, ["mcp_servers", "node_repl"]);
		expect(nodeRepl?.env_vars).toEqual(["FOO", "BAR"]);
		expect(nodeRepl?.startup_timeout_sec).toBe(30);
		expect(nodeRepl?.args).toEqual(["--experimental"]);

		const disabled = setCodexMcpEnabled("node_repl", false, configPath);
		expect(disabled.servers[0]?.enabled).toBe(false);

		const removed = deleteCodexMcp("node_repl", configPath);
		expect(removed.servers).toHaveLength(0);
		expect(readFileSync(configPath, "utf8")).toContain("[tui]");
	});

	it("supports provider CRUD, default model switching, and API key resolution", () => {
		const initial = listCodexProviders(configPath, cachePath);
		expect(initial.defaultModel).toEqual({ provider: "openai", id: "gpt-6.3-astra" });

		process.env.TEST_CODEX_KEY = "env-secret-123";
		try {
			const saved = saveCodexProvider(
				{
					id: "custom-gw",
					name: "Custom Gateway",
					baseUrl: "https://gw.example.com/v1",
					api: "openai-responses",
					apiKey: "$TEST_CODEX_KEY",
					models: [{ id: "model-a", name: "Model A", reasoning: true, input: ["text"] }],
				},
				configPath,
				cachePath,
			);
			expect(saved.providers).toHaveLength(1);
			expect(saved.providers[0]?.hasKey).toBe(true);
			expect(saved.providers[0]?.api).toBe("openai-responses");
			expect(readCodexProviderApiKey("custom-gw", configPath)).toBe("env-secret-123");

			const rawAfterSave = readFileSync(configPath, "utf8");
			expect(rawAfterSave).toContain("[model_providers.custom-gw]");
			expect(rawAfterSave).toContain('env_key = "TEST_CODEX_KEY"');
			expect(rawAfterSave).not.toContain('"model-a"');

			const switched = setCodexDefaultModel({ provider: "custom-gw", id: "model-a" }, configPath, cachePath);
			expect(switched.defaultModel).toEqual({ provider: "custom-gw", id: "model-a" });

			const backToOpenAi = setCodexDefaultModel({ provider: "openai", id: "gpt-6.3-astra" }, configPath, cachePath);
			expect(backToOpenAi.defaultModel).toEqual({ provider: "openai", id: "gpt-6.3-astra" });
			expect(parseCodexToml(readFileSync(configPath, "utf8")).root.model_provider).toBeUndefined();

			setCodexDefaultModel({ provider: "custom-gw", id: "model-a" }, configPath, cachePath);
			const deleted = deleteCodexProvider("custom-gw", configPath, cachePath);
			expect(deleted.providers).toHaveLength(0);
			expect(deleted.defaultModel).toBeUndefined();
		} finally {
			delete process.env.TEST_CODEX_KEY;
		}
	});

	it("preserves multiline strings, BOM, raw scalars, and rejects duplicate creates and unsafe keys", () => {
		const tricky = `\uFEFFdeveloper_instructions = """\n[model_providers.fake]\nmodel = "nope"\n\n\nkeep blank lines\n"""\nhex_flag = 0x10\n[mcp_servers]\ninline_srv = { command = "node", args = ["a"] }\n`;
		writeFileSync(configPath, tricky, "utf8");

		const parsed = parseCodexToml(tricky);
		expect(parsed.root.developer_instructions).toContain("[model_providers.fake]");
		expect(listCodexMcp(configPath).servers.map((s) => s.name)).toEqual(["inline_srv"]);

		// Duplicate create must throw instead of silently overwriting.
		expect(() => saveCodexMcp({ name: "inline_srv", transport: "stdio", command: "bun" }, configPath)).toThrow(
			/already exists/,
		);

		// Updating an inline entry must strip it so no duplicate TOML key remains.
		saveCodexMcp(
			{ previousName: "inline_srv", name: "inline_srv", transport: "stdio", command: "node", args: ["b"] },
			configPath,
		);
		const after = readFileSync(configPath, "utf8");
		expect(after.startsWith("\uFEFF")).toBe(true);
		expect(after).toContain("\n\n\nkeep blank lines");
		expect(after).toContain("hex_flag = 0x10");
		expect(after).not.toContain("inline_srv = {");
		expect(after).toContain("[mcp_servers.inline_srv]");

		// Top-level model update must never touch `model = "nope"` inside multiline string.
		setCodexDefaultModel({ provider: "openai", id: "gpt-6.3-astra" }, configPath, cachePath);
		const withModel = readFileSync(configPath, "utf8");
		expect(withModel.startsWith("\uFEFF")).toBe(true);
		expect(withModel).toContain('model = "nope"');
		expect(parseCodexToml(withModel).root.model).toBe("gpt-6.3-astra");

		expect(() => setCodexMcpEnabled("__proto__", false, configPath)).toThrow(/not found/);
	});
});
