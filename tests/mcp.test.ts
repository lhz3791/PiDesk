/**
 * MCP settings: the file format pi reads, the edits the form performs, and the
 * local round trip. The remote path uses the same parser, so these assertions
 * cover the meaning of an edit on both hosts.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ExtensionUiRequest, McpServerInput } from "../src/shared/protocol/types";
import {
	applyMcpServer,
	parseMcpDocument,
	removeMcpServer,
	setMcpServerEnabled,
	summarizeMcpDocument,
} from "../src/main/features/mcp/config";
import {
	deleteMcpServer,
	listMcpServers,
	localMcpPath,
	saveMcpServer,
	setMcpServerEnabled as toggleMcpServer,
} from "../src/main/features/mcp";
import {
	describeServer,
	formatArgs,
	formatPairs,
	parseArgs,
	parsePairs,
	parseToolExposure,
} from "../src/renderer/src/features/settings/lib/mcp-form";
import { parseMcpReport } from "../src/renderer/src/features/dialogs/lib/mcp-notice";
import { createExtensionActions } from "../src/renderer/src/features/dialogs/state";

const stdio: McpServerInput = {
	name: "filesystem",
	enabled: true,
	transport: "stdio",
	command: "npx",
	args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
	env: { TOOLS_KEY: "${TOOLS_KEY}" },
};

function document(servers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
	return parseMcpDocument("/tmp/mcp.json", JSON.stringify({ ...extra, mcpServers: servers }));
}

describe("MCP document", () => {
	it("summarizes entries and hides disabled ones from the enabled flag", () => {
		const config = summarizeMcpDocument(
			document({
				zeta: { url: "https://example.com/mcp", enabled: false, headers: { Authorization: "Bearer x" } },
				alpha: { command: "npx", args: ["-y", "server"], timeout: 30 },
			}),
		);
		expect(config.servers.map((server) => server.name)).toEqual(["alpha", "zeta"]);
		expect(config.servers[0]).toMatchObject({ transport: "stdio", enabled: true, command: "npx", timeout: 30 });
		expect(config.servers[0]!.exposure).toBe("codemode");
		expect(config.servers[1]).toMatchObject({
			transport: "http",
			enabled: false,
			url: "https://example.com/mcp",
			headers: { Authorization: "Bearer x" },
		});
	});

	it("reports a corrupt file instead of replacing it", () => {
		expect(() => parseMcpDocument("/tmp/mcp.json", "{")).toThrow(/not valid JSON/);
		expect(() => parseMcpDocument("/tmp/mcp.json", "{}", true)).not.toThrow();
		expect(() => parseMcpDocument("/tmp/mcp.json", JSON.stringify({ mcpServers: [] }))).toThrow(/must be an object/);
	});

	it("creates a stdio entry with only the fields the form filled", () => {
		const next = applyMcpServer(document({}), stdio);
		const entry = (next.raw.mcpServers as Record<string, Record<string, unknown>>).filesystem!;
		expect(entry).toEqual({
			command: "npx",
			args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
			env: { TOOLS_KEY: "${TOOLS_KEY}" },
		});
	});

	it("stores a non-default exposure and per-tool overrides", () => {
		const next = applyMcpServer(document({}), {
			...stdio,
			exposure: "direct",
			toolExposure: { search_code: "deferred", "delete_*": "hidden" },
		});
		const entry = (next.raw.mcpServers as Record<string, Record<string, unknown>>).filesystem!;
		expect(entry.exposure).toBe("direct");
		expect(entry.toolExposure).toEqual({ search_code: "deferred", "delete_*": "hidden" });
	});

	it("normalizes the codemode alias and omits pi's default mode", () => {
		const config = summarizeMcpDocument(
			document({ filesystem: { command: "npx", exposure: "codemode-deferred", toolExposure: { read: "direct" } } }),
		);
		expect(config.servers[0]).toMatchObject({ exposure: "codemode", toolExposure: { read: "direct" } });

		const next = applyMcpServer(document({ filesystem: { command: "npx", exposure: "hidden" } }), {
			...stdio,
			previousName: "filesystem",
			exposure: "codemode",
			toolExposure: {},
		});
		const entry = (next.raw.mcpServers as Record<string, Record<string, unknown>>).filesystem!;
		expect(entry.exposure).toBeUndefined();
		expect(entry.toolExposure).toBeUndefined();
	});

	it("rejects an unknown exposure mode", () => {
		expect(() =>
			applyMcpServer(document({}), {
				...stdio,
				exposure: "always" as unknown as McpServerInput["exposure"],
			}),
		).toThrow(/exposure mode/);
	});

	it("keeps the list switch's state when the form did not carry an enabled flag", () => {
		const next = applyMcpServer(document({ filesystem: { command: "npx", enabled: false } }), {
			...stdio,
			enabled: undefined,
			previousName: "filesystem",
		});
		const entry = (next.raw.mcpServers as Record<string, Record<string, unknown>>).filesystem!;
		expect(entry.enabled).toBe(false);
		// Creating an entry without a flag must leave it enabled, pi's default.
		const created = applyMcpServer(document({}), { ...stdio, enabled: undefined, name: "fresh" });
		expect((created.raw.mcpServers as Record<string, Record<string, unknown>>).fresh!.enabled).toBeUndefined();
	});

	it("keeps fields the form does not edit when renaming", () => {
		const next = applyMcpServer(document({ filesystem: { command: "npx", exposure: "direct", timeout: 45 } }), {
			...stdio,
			previousName: "filesystem",
			name: "files",
		});
		const servers = next.raw.mcpServers as Record<string, Record<string, unknown>>;
		expect(servers.filesystem).toBeUndefined();
		expect(servers.files).toMatchObject({ command: "npx", exposure: "direct", timeout: 45 });
	});

	it("keeps OAuth settings when editing an HTTP server", () => {
		const next = applyMcpServer(document({ docs: { url: "https://old/mcp", oauth: { clientId: "x" } } }), {
			name: "docs",
			previousName: "docs",
			enabled: true,
			transport: "http",
			url: "https://new/mcp",
		});
		const entry = (next.raw.mcpServers as Record<string, Record<string, unknown>>).docs!;
		expect(entry.url).toBe("https://new/mcp");
		expect(entry.oauth).toEqual({ clientId: "x" });
	});

	it("switching transport drops the fields of the other transport", () => {
		const next = applyMcpServer(document({ docs: { url: "https://old/mcp", oauth: { clientId: "x" } } }), {
			name: "docs",
			previousName: "docs",
			enabled: false,
			transport: "stdio",
			command: "uvx",
			args: [],
		});
		const entry = (next.raw.mcpServers as Record<string, Record<string, unknown>>).docs!;
		expect(entry.command).toBe("uvx");
		expect(entry.url).toBeUndefined();
		expect(entry.oauth).toBeUndefined();
		expect(entry.enabled).toBe(false);
	});

	it("rejects names pi cannot turn into tool names", () => {
		expect(() => applyMcpServer(document({}), { ...stdio, name: "bad name" })).toThrow(/only letters/);
		expect(() => applyMcpServer(document({}), { ...stdio, name: "a.b" })).toThrow(/only letters/);
		expect(() => applyMcpServer(document({}), { ...stdio, name: "" })).toThrow(/only letters/);
	});

	it("rejects names pi considers the same server", () => {
		expect(() => applyMcpServer(document({ "my-tools": { command: "x" } }), { ...stdio, name: "my_tools" })).toThrow(
			/already exists/,
		);
	});

	it("requires a command or an http URL", () => {
		expect(() => applyMcpServer(document({}), { ...stdio, command: " " })).toThrow(/command/);
		expect(() => applyMcpServer(document({}), { ...stdio, transport: "http", url: "example.com" })).toThrow(/http/);
	});

	it("removes an entry and can disable another", () => {
		const removed = removeMcpServer(document({ a: { command: "a" }, b: { command: "b" } }), "a");
		expect(Object.keys(removed.raw.mcpServers as object)).toEqual(["b"]);
		const disabled = setMcpServerEnabled(removed, "b", false);
		expect((disabled.raw.mcpServers as Record<string, Record<string, unknown>>).b!.enabled).toBe(false);
		const enabled = setMcpServerEnabled(disabled, "b", true);
		expect((enabled.raw.mcpServers as Record<string, Record<string, unknown>>).b!.enabled).toBeUndefined();
	});
});

describe("MCP local files", () => {
	let agentDir: string;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "pidesk-mcp-"));
		process.env.PI_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
		delete process.env.PI_AGENT_DIR;
	});

	it("starts with an empty list before the file exists", async () => {
		const config = await listMcpServers();
		expect(config).toEqual({ path: join(agentDir, "mcp.json"), exists: false, servers: [] });
		expect(localMcpPath()).toBe(join(agentDir, "mcp.json"));
	});

	it("writes, toggles and deletes servers through the real file", async () => {
		const saved = await saveMcpServer(stdio);
		expect(saved.exists).toBe(true);
		expect(saved.servers).toHaveLength(1);
		const path = localMcpPath();
		if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			mcpServers: {
				filesystem: {
					command: "npx",
					args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
					env: { TOOLS_KEY: "${TOOLS_KEY}" },
				},
			},
		});

		const disabled = await toggleMcpServer("filesystem", false);
		expect(disabled.servers[0]!.enabled).toBe(false);

		const removed = await deleteMcpServer("filesystem");
		expect(removed.servers).toEqual([]);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ mcpServers: {} });
	});

	it("keeps unrelated top-level keys when saving", async () => {
		writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ version: 2, mcpServers: {} }));
		await saveMcpServer({ ...stdio, description: "Project files" });
		const raw = JSON.parse(readFileSync(join(agentDir, "mcp.json"), "utf8")) as Record<string, unknown>;
		expect(raw.version).toBe(2);
		expect((raw.mcpServers as Record<string, Record<string, unknown>>).filesystem!.description).toBe("Project files");
	});
});

describe("MCP form text", () => {
	it("turns textarea lines into arguments without losing spaces", () => {
		expect(parseArgs("-y\n  --name with space \n\n.")).toEqual(["-y", "--name with space", "."]);
		expect(formatArgs(["-y", "server"])).toBe("-y\nserver");
	});

	it("parses KEY=value pairs up to the first separator", () => {
		expect(parsePairs("A=1\nTOKEN=a=b\n")).toEqual({ A: "1", TOKEN: "a=b" });
		expect(parsePairs("missing")).toBeNull();
		expect(parsePairs("=value")).toBeNull();
		expect(formatPairs({ A: "1", TOKEN: "a=b" })).toBe("A=1\nTOKEN=a=b");
	});

	it("labels a server by its command or endpoint", () => {
		expect(
			describeServer({
				name: "a",
				enabled: true,
				transport: "stdio",
				exposure: "codemode",
				command: "npx",
				args: ["-y", "x"],
			}),
		).toBe("npx -y x");
		expect(
			describeServer({
				name: "b",
				enabled: true,
				transport: "http",
				exposure: "direct",
				url: "https://example.com/mcp",
			}),
		).toBe("https://example.com/mcp");
	});

	it("parses per-tool exposure lines", () => {
		expect(parseToolExposure("search_code=direct\ndelete_*=hidden\n")).toEqual({
			search_code: "direct",
			"delete_*": "hidden",
		});
		expect(parseToolExposure("search_code=always")).toBeNull();
		expect(parseToolExposure("search_code")).toBeNull();
		expect(formatPairs({ search_code: "direct", "delete_*": "hidden" })).toBe("search_code=direct\ndelete_*=hidden");
	});
});

/**
 * pi probes every enabled MCP server when a session starts and reports the ones it
 * could not use. That report describes the machine, not a failed action, so the
 * desktop turns it into the grey rows of the MCP panel instead of a startup toast.
 * These assertions pin both halves of that rule.
 */
type FakeNotice = { level: string; message: string; detail?: string };

function harness() {
	const state = {
		notices: [] as FakeNotice[],
		mcpProblems: {} as Record<string, string>,
		pendingUi: [] as ExtensionUiRequest[],
		statusEntries: {} as Record<string, string>,
		widgets: {} as Record<string, string[]>,
		pushNotice(level: string, message: string, detail?: string) {
			state.notices.push({ level, message, detail });
		},
	};
	const api = {
		get: () => state,
		set: (patch: unknown) => {
			const next = typeof patch === "function" ? (patch as (current: typeof state) => object)(state) : patch;
			Object.assign(state, next);
		},
	};
	return { state, actions: createExtensionActions(api as never) };
}

function notify(actions: ReturnType<typeof harness>["actions"], message: string): void {
	actions.handleExtensionUi({
		type: "extension_ui_request",
		id: "notice",
		method: "notify",
		message,
		notifyType: "warning",
	} as ExtensionUiRequest);
}

describe("MCP startup reports", () => {
	it("reads one server per line and drops the fix hint", () => {
		expect(
			parseMcpReport(
				[
					"MCP servers need attention:",
					"  unreal: failed: fetch failed",
					"  docs: needs sign-in",
					"Run /mcp to fix.",
				].join("\n"),
			),
		).toEqual({
			problems: [
				{ server: "unreal", detail: "failed: fetch failed" },
				{ server: "docs", detail: "needs sign-in" },
			],
			notes: [],
		});
	});

	it("keeps a line it cannot attribute to a server as a note", () => {
		expect(parseMcpReport("MCP servers need attention:\n  config: Unexpected token\nRun /mcp to fix.")).toEqual({
			problems: [],
			notes: ["config: Unexpected token"],
		});
	});

	it("leaves every other notification alone", () => {
		expect(parseMcpReport("MCP failed to load: boom")).toBeUndefined();
		expect(parseMcpReport("Work finished")).toBeUndefined();
	});

	it("greys the reported servers without a notice, and still reports config errors", () => {
		const { state, actions } = harness();

		notify(actions, "MCP servers need attention:\n  unreal: failed: fetch failed\nRun /mcp to fix.");
		expect(state.notices).toEqual([]);
		expect(state.mcpProblems).toEqual({ unreal: "failed: fetch failed" });

		// An incremental report names only the servers it retried; the earlier row stays.
		notify(actions, "MCP servers need attention:\n  tavily: needs sign-in\nRun /mcp to fix.");
		expect(state.mcpProblems).toEqual({ unreal: "failed: fetch failed", tavily: "needs sign-in" });
		expect(state.notices).toEqual([]);

		notify(actions, "MCP servers need attention:\n  config: Unexpected token\nRun /mcp to fix.");
		expect(state.notices).toHaveLength(1);
		expect(state.notices[0]).toMatchObject({ level: "warning", detail: "config: Unexpected token" });

		notify(actions, "Work finished");
		expect(state.notices).toHaveLength(2);
		expect(state.notices[1]).toMatchObject({ level: "warning", message: "Work finished" });
	});
});
