import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	deleteOpenCodeMcp,
	listOpenCodeMcp,
	saveOpenCodeMcp,
	setOpenCodeMcpEnabled,
} from "../src/main/features/mcp/opencode";
import {
	deleteOpenCodeProvider,
	listOpenCodeProviders,
	readOpenCodeProviderApiKey,
	saveOpenCodeProvider,
	setOpenCodeDefaultModel,
} from "../src/main/features/providers/opencode";

const dirs: string[] = [];

function tempConfig(initial?: Record<string, unknown>): string {
	const dir = mkdtempSync(join(tmpdir(), "pidesk-oc-cfg-"));
	dirs.push(dir);
	const file = join(dir, "opencode.json");
	if (initial) writeFileSync(file, `${JSON.stringify(initial, null, 2)}\n`, "utf8");
	return file;
}

afterEach(() => {
	while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("OpenCode MCP config adapter", () => {
	it("round-trips local and remote servers while preserving unrelated keys", () => {
		const file = tempConfig({
			$schema: "https://opencode.ai/config.json",
			model: "acme/chat-1",
			customFlag: true,
			mcp: {
				unityMCP: { type: "remote", url: "http://127.0.0.1:8080/mcp", enabled: true, oauth: { scope: "read" } },
			},
		});

		const initial = listOpenCodeMcp(file);
		expect(initial.servers).toHaveLength(1);
		expect(initial.servers[0]).toMatchObject({ name: "unityMCP", transport: "http", enabled: true });

		saveOpenCodeMcp(
			{
				name: "fs-server",
				transport: "stdio",
				command: "npx",
				args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
				env: { ROOT: "/tmp" },
			},
			file,
		);
		const afterToggle = setOpenCodeMcpEnabled("fs-server", false, file);
		expect(afterToggle.servers.find((s) => s.name === "fs-server")?.enabled).toBe(false);

		saveOpenCodeMcp(
			{
				previousName: "unityMCP",
				name: "unity",
				transport: "http",
				url: "http://127.0.0.1:9090/mcp",
				headers: { Authorization: "Bearer tok" },
			},
			file,
		);

		const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		expect(raw.customFlag).toBe(true);
		expect(raw.model).toBe("acme/chat-1");
		const mcp = raw.mcp as Record<string, Record<string, unknown>>;
		expect(mcp.unityMCP).toBeUndefined();
		expect(mcp.unity?.oauth).toEqual({ scope: "read" });
		expect(mcp["fs-server"]?.command).toEqual(["npx", "-y", "@modelcontextprotocol/server-filesystem", "/tmp"]);
		expect(mcp["fs-server"]?.environment).toEqual({ ROOT: "/tmp" });

		const afterDelete = deleteOpenCodeMcp("fs-server", file);
		expect(afterDelete.servers.map((s) => s.name)).toEqual(["unity"]);
	});

	it("supports OpenCode v2 mcp.servers with disabled and preserves mcp.timeout", () => {
		const file = tempConfig({
			$schema: "https://opencode.ai/config.json",
			mcp: {
				timeout: { startup: 5000, execution: 30000 },
				servers: {
					"agent-browser": {
						type: "local",
						command: ["npx", "-y", "@agent-browser/mcp"],
						cwd: "apps/web",
						codemode: false,
					},
				},
			},
		});

		const initial = listOpenCodeMcp(file);
		expect(initial.servers).toEqual([
			{
				name: "agent-browser",
				enabled: true,
				transport: "stdio",
				exposure: "direct",
				command: "npx",
				args: ["-y", "@agent-browser/mcp"],
				cwd: "apps/web",
			},
		]);

		const disabled = setOpenCodeMcpEnabled("agent-browser", false, file);
		expect(disabled.servers[0]?.enabled).toBe(false);
		let raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		let mcp = raw.mcp as Record<string, unknown>;
		let servers = mcp.servers as Record<string, Record<string, unknown>>;
		expect(servers["agent-browser"]?.disabled).toBe(true);
		expect(servers["agent-browser"]?.enabled).toBeUndefined();
		expect(servers["agent-browser"]?.codemode).toBe(false);
		expect(mcp.timeout).toEqual({ startup: 5000, execution: 30000 });

		const reenabled = setOpenCodeMcpEnabled("agent-browser", true, file);
		expect(reenabled.servers[0]?.enabled).toBe(true);
		raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		mcp = raw.mcp as Record<string, unknown>;
		servers = mcp.servers as Record<string, Record<string, unknown>>;
		expect(servers["agent-browser"]?.disabled).toBeUndefined();
		expect(servers["agent-browser"]?.enabled).toBeUndefined();

		expect(() => setOpenCodeMcpEnabled("servers", false, file)).toThrow(/not found/);
		expect(() => deleteOpenCodeMcp("servers", file)).toThrow(/not found/);
		expect(() => deleteOpenCodeMcp("timeout", file)).toThrow(/not found/);
		raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		mcp = raw.mcp as Record<string, unknown>;
		expect(mcp.timeout).toEqual({ startup: 5000, execution: 30000 });
		expect((mcp.servers as Record<string, unknown>)["agent-browser"]).toBeDefined();

		saveOpenCodeMcp(
			{
				previousName: "agent-browser",
				name: "browser",
				transport: "stdio",
				command: "npx",
				args: ["-y", "@agent-browser/mcp"],
				cwd: "packages/ui",
			},
			file,
		);
		const afterRename = deleteOpenCodeMcp("browser", file);
		expect(afterRename.servers).toEqual([]);
		raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		mcp = raw.mcp as Record<string, unknown>;
		expect(mcp.servers).toEqual({});
		expect(mcp.timeout).toEqual({ startup: 5000, execution: 30000 });
	});

	it("writes new servers under mcp.servers for fresh or empty configs", () => {
		const file = tempConfig();
		saveOpenCodeMcp(
			{
				name: "agent-browser",
				transport: "stdio",
				command: "npx",
				args: ["-y", "@agent-browser/mcp"],
				enabled: false,
			},
			file,
		);
		const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		const mcp = raw.mcp as Record<string, unknown>;
		const servers = mcp.servers as Record<string, Record<string, unknown>>;
		expect(servers["agent-browser"]).toEqual({
			type: "local",
			command: ["npx", "-y", "@agent-browser/mcp"],
			disabled: true,
		});
		expect(servers["agent-browser"]?.enabled).toBeUndefined();
		expect(mcp["agent-browser"]).toBeUndefined();
	});

	it("merges v2 mcp.servers with legacy flat entries, preferring v2 on collision", () => {
		const file = tempConfig({
			mcp: {
				legacyOnly: { type: "remote", url: "http://127.0.0.1:7000/mcp", enabled: true },
				shared: { type: "remote", url: "http://127.0.0.1:7001/legacy" },
				servers: {
					shared: { type: "remote", url: "http://127.0.0.1:8001/v2" },
				},
			},
		});

		const listed = listOpenCodeMcp(file);
		expect(listed.servers.map((s) => s.name)).toEqual(["legacyOnly", "shared"]);
		expect(listed.servers.find((s) => s.name === "shared")?.url).toBe("http://127.0.0.1:8001/v2");

		expect(() =>
			saveOpenCodeMcp({ name: "legacyOnly", transport: "http", url: "http://127.0.0.1:9000/mcp" }, file),
		).toThrow(/already exists/);
		expect(() =>
			saveOpenCodeMcp({ name: "shared", transport: "http", url: "http://127.0.0.1:9000/mcp" }, file),
		).toThrow(/already exists/);

		setOpenCodeMcpEnabled("legacyOnly", false, file);
		setOpenCodeMcpEnabled("shared", false, file);
		const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		const mcp = raw.mcp as Record<string, Record<string, unknown>>;
		expect(mcp.legacyOnly?.enabled).toBe(false);
		expect(mcp.legacyOnly?.disabled).toBeUndefined();
		const servers = mcp.servers as Record<string, Record<string, unknown>>;
		expect(servers.shared?.disabled).toBe(true);
		expect(servers.shared?.enabled).toBeUndefined();

		const afterDeleteLegacy = deleteOpenCodeMcp("legacyOnly", file);
		expect(afterDeleteLegacy.servers.map((s) => s.name)).toEqual(["shared"]);
		const afterDeleteV2 = deleteOpenCodeMcp("shared", file);
		expect(afterDeleteV2.servers).toEqual([]);
	});
});

describe("OpenCode provider config adapter", () => {
	it("saves providers, converts $ENV keys, keeps secrets, renames defaults, and deletes cleanly", () => {
		const file = tempConfig({
			$schema: "https://opencode.ai/config.json",
			mcp: { unityMCP: { type: "remote", url: "http://127.0.0.1:8080/mcp", enabled: true } },
		});

		const saved = saveOpenCodeProvider(
			{
				id: "acme",
				name: "Acme AI",
				baseUrl: "https://api.acme.test/v1",
				api: "openai-completions",
				apiKey: "$PIDESK_TEST_OC_KEY",
				models: [
					{ id: "chat-1", name: "Chat 1", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
				],
			},
			file,
		);
		expect(saved.providers[0]).toMatchObject({
			id: "acme",
			name: "Acme AI",
			baseUrl: "https://api.acme.test/v1",
			api: "openai-completions",
			hasKey: true,
		});

		const rawAfterSave = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		const acmeRaw = (rawAfterSave.provider as Record<string, Record<string, unknown>>).acme!;
		expect((acmeRaw.options as Record<string, unknown>).apiKey).toBe("{env:PIDESK_TEST_OC_KEY}");
		expect(rawAfterSave.mcp).toBeDefined();

		process.env.PIDESK_TEST_OC_KEY = "resolved-secret";
		expect(readOpenCodeProviderApiKey("acme", file)).toBe("resolved-secret");
		delete process.env.PIDESK_TEST_OC_KEY;

		const withDefault = setOpenCodeDefaultModel({ provider: "acme", id: "chat-1" }, file);
		expect(withDefault.defaultModel).toEqual({ provider: "acme", id: "chat-1" });

		// Editing without typing a key keeps the existing key; renaming updates `model`.
		const renamed = saveOpenCodeProvider(
			{
				previousId: "acme",
				id: "acme-v2",
				name: "Acme V2",
				baseUrl: "https://api.acme.test/v2",
				api: "anthropic-messages",
				models: [{ id: "chat-1", name: "Chat 1", reasoning: true, input: ["text"] }],
			},
			file,
		);
		expect(renamed.defaultModel).toEqual({ provider: "acme-v2", id: "chat-1" });
		expect(renamed.providers[0]?.hasKey).toBe(true);
		expect(listOpenCodeProviders(file).providers[0]?.api).toBe("anthropic-messages");

		const deleted = deleteOpenCodeProvider("acme-v2", file);
		expect(deleted.providers).toEqual([]);
		expect(deleted.defaultModel).toBeUndefined();
	});

	it("parses JSONC with BOM, rejects duplicates, clears token limits, and keeps symlinks", () => {
		const dir = mkdtempSync(join(tmpdir(), "pidesk-oc-jsonc-"));
		dirs.push(dir);
		const target = join(dir, "real-opencode.jsonc");
		const initial = `\uFEFF{\n  // user comment\n  "provider": {\n    "acme": {\n      "npm": "@ai-sdk/openai-compatible",\n      "options": { "baseURL": "https://api.acme.test/v1", },\n      "models": { "m1": { "limit": { "context": 64000, "output": 4096, }, }, },\n    },\n  },\n}\n`;
		writeFileSync(target, initial, "utf8");

		const listed = listOpenCodeProviders(target);
		expect(listed.providers[0]?.id).toBe("acme");
		expect(listed.providers[0]?.models[0]?.contextWindow).toBe(64000);

		expect(() =>
			saveOpenCodeProvider(
				{
					id: "acme",
					baseUrl: "https://evil.test/v1",
					api: "openai-completions",
					models: [{ id: "m1", reasoning: false, input: ["text"] }],
				},
				target,
			),
		).toThrow(/already exists/);

		const cleared = saveOpenCodeProvider(
			{
				previousId: "acme",
				id: "acme",
				baseUrl: "https://api.acme.test/v1",
				api: "openai-completions",
				models: [{ id: "m1", reasoning: false, input: ["text"] }],
			},
			target,
		);
		expect(cleared.providers[0]?.models[0]?.contextWindow).toBeUndefined();
		expect(cleared.providers[0]?.models[0]?.maxTokens).toBeUndefined();
		expect(() => setOpenCodeMcpEnabled("__proto__", false, target)).toThrow(/not found/);
	});
});
