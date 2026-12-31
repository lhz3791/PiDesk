import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { importDesktopSettings, SETTINGS_FILE } from "../src/main/app/settings-store";
import { createTauriBridge, TauriTransport, type TauriCore } from "../src/renderer/src/app/bridge-tauri";
import type { DesktopFrame } from "../src/shared/protocol/desktop";

interface DispatchTable {
	invoke(channel: string, args: unknown[]): Promise<unknown>;
	send(channel: string, args: unknown[]): void;
}

/** Exercise both sides across a JSON boundary, including delivery before the
 * dispatch acknowledgement and responses that arrive out of order. */
function connect(table: DispatchTable) {
	class Channel {
		onmessage!: (frame: DesktopFrame) => void;
	}
	let events: Channel;
	const deliver = (frame: DesktopFrame) => events.onmessage(JSON.parse(JSON.stringify(frame)));
	const core: TauriCore = {
		Channel,
		async invoke(command, args) {
			if (command === "connect") {
				events = args.events as Channel;
				return;
			}
			const frame = args.frame as { id?: string; channel: string; args: unknown[] };
			if (!frame.id) {
				table.send(frame.channel, frame.args);
				return;
			}
			try {
				const data = await table.invoke(frame.channel, frame.args);
				deliver({ kind: "reply", id: frame.id, data });
			} catch (error) {
				deliver({ kind: "reply", id: frame.id, error: error instanceof Error ? error.message : String(error) });
			}
		},
	};
	return { bridge: createTauriBridge(new TauriTransport(core)), deliver };
}

describe("Tauri desktop bridge", () => {
	it("exposes only listing, reading and deleting a skill by id", async () => {
		const invoke = vi.fn().mockResolvedValue(null);
		const { bridge } = connect({ invoke, send: vi.fn() });
		expect(
			Object.keys(bridge)
				.filter((name) => /skill/i.test(name))
				.sort(),
		).toEqual(["deleteSkill", "listSkills", "readSkill"]);
		await bridge.listSkills("pi", "/work");
		await bridge.readSkill("pi", "/work", "id");
		await bridge.deleteSkill("pi", "/work", "id");
		expect(invoke.mock.calls).toEqual([
			["pi:skills-list", ["pi", "/work"]],
			["pi:skills-read", ["pi", "/work", "id"]],
			["pi:skills-delete", ["pi", "/work", "id"]],
		]);
	});

	it("forwards the desktop relaunch selection, including an idle launch", () => {
		const { bridge, deliver } = connect({ invoke: vi.fn(), send: vi.fn() });
		const select = vi.fn();
		const stop = bridge.onRelaunch!(select);
		const target = { cwd: "/work", sessionPath: "acp://codex/live" };
		for (const payload of [target, null]) deliver({ kind: "event", channel: "pi:relaunch", payload });
		stop();
		deliver({ kind: "event", channel: "pi:relaunch", payload: target });
		expect(select.mock.calls).toEqual([[target], [null]]);
	});

	it("opens an HTML window independently of ordinary file reads and routes native git actions", async () => {
		const invoke = vi.fn().mockResolvedValue(null);
		const { bridge } = connect({ invoke, send: vi.fn() });
		await bridge.openHtmlPreview("/work", "demo/index.html", "?v=1#intro");
		await bridge.previewFile("/work", "demo/index.html");
		await bridge.saveFile("/work", "a.ts", "next", { expectedRev: "abc", force: false });
		await bridge.searchFiles?.("/work", "foo", 40);
		await bridge.gitCommit("/work", "chore: save", true);
		await bridge.gitPush("/work");
		await bridge.gitStage("/work", "a.ts");
		await bridge.gitUnstage("/work");
		await bridge.gitDiscard("/work", "a.ts");
		expect(invoke.mock.calls).toEqual([
			["pi:html-preview", ["/work", "demo/index.html", "?v=1#intro"]],
			["pi:files-preview", ["/work", "demo/index.html"]],
			["pi:files-save", ["/work", "a.ts", "next", { expectedRev: "abc", force: false }]],
			["pi:files-search", ["/work", "foo", 40]],
			["pi:git-commit", ["/work", "chore: save", true]],
			["pi:git-push", ["/work"]],
			["pi:git-stage", ["/work", "a.ts"]],
			["pi:git-unstage", ["/work"]],
			["pi:git-discard", ["/work", "a.ts"]],
		]);
	});

	it("only sends the selected kernel ID and update mode to the native installer", async () => {
		const invoke = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce({ status: "busy" });
		const { bridge } = connect({ invoke, send: vi.fn() });
		expect(await bridge.checkKernelUpdates()).toEqual([]);
		expect(await bridge.installKernelUpdate("opencode", false)).toEqual({ status: "busy" });
		await bridge.openKernelConfigFolder("pi");
		await bridge.addKernel("codex");
		expect(invoke.mock.calls).toEqual([
			["pi:kernel-check", []],
			["pi:kernel-install", ["opencode", false]],
			["pi:kernel-open-config-folder", ["pi"]],
			["pi:kernel-add", ["codex"]],
		]);
	});
	it("builds the outline from native previews without replacing the live leaf with the last append", async () => {
		const { bridge } = connect({
			send: vi.fn(),
			async invoke(channel, args) {
				expect(channel).toBe("pi:session-tree");
				expect(args).toEqual(["session.jsonl"]);
				return {
					sessionPath: "session.jsonl",
					leafId: "r",
					entries: [
						{ type: "message", id: "u", message: { role: "user", content: "hello" } },
						{
							type: "message",
							id: "a",
							parentId: "u",
							message: {
								role: "assistant",
								content: [{ type: "toolCall", id: "c", name: "read", arguments: { preview: "file.ts" } }],
							},
						},
						{
							type: "message",
							id: "r",
							parentId: "a",
							message: { role: "toolResult", toolCallId: "c", content: "result" },
						},
						{ type: "message", id: "b", parentId: "u", message: { role: "user", content: "other" } },
					],
				};
			},
		});
		const tree = await bridge.sessionTree("session.jsonl");
		expect(tree.leafId).toBe("u");
		expect(tree.sessionPath).toBe("session.jsonl");
		expect(tree.rows[0]?.steps).toMatchObject([{ name: "read", preview: "file.ts" }]);
		expect(tree.rows[1]?.active).toBe(false);
	});
	it("imports legacy desktop preferences once without transferring host credentials or network access", () => {
		const root = mkdtempSync(join(tmpdir(), "pidesk-upgrade-"));
		try {
			const profile = join(root, "dev.pidesk.desktop");
			const legacy = join(root, "pidesk");
			mkdirSync(profile);
			mkdirSync(legacy);
			const local = { theme: "dark", openWorkspaces: ["/a", "/b"], activeWorkspace: "/b", locale: "zh" };
			const original = JSON.stringify({
				...local,
				webAccess: { enabled: true, token: "private" },
				connectionPassword: "encrypted",
				activeEnvironment: "ssh",
				remoteEnvironments: [],
			});
			const file = join(profile, SETTINGS_FILE);
			writeFileSync(join(legacy, SETTINGS_FILE), original);
			importDesktopSettings(profile);
			expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(local);
			if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
			writeFileSync(file, "{}");
			importDesktopSettings(profile);
			expect(readFileSync(file, "utf8")).toBe("{}");
			expect(readFileSync(join(legacy, SETTINGS_FILE), "utf8")).toBe(original);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("keeps concurrent replies and batched events separate and rejects pending calls on EOF", async () => {
		const send = vi.fn();
		const { bridge, deliver } = connect({
			send,
			invoke: async (channel) => {
				if (channel === "pi:get-state") return new Promise(() => {});
				return ["workspace"];
			},
		});
		const pending = bridge.getState();
		const seen: string[] = [];
		const stop = bridge.onEvent((event) => seen.push(event.type));
		const batch: DesktopFrame = { kind: "event", channel: "pi:event", payload: [{ type: "start" }, { type: "end" }] };
		deliver(batch);
		stop();
		deliver(batch);
		expect(seen).toEqual(["start", "end"]);
		bridge.reportRendererError("failed", "a\nb");
		await expect(bridge.listWorkspaces()).resolves.toEqual(["workspace"]);
		expect(send).toHaveBeenCalledWith("app:renderer-error", ["failed", "a\nb"]);
		deliver({ kind: "closed" });
		await expect(pending).rejects.toThrow();
		await expect(bridge.getState()).rejects.toThrow();
	});

	it("passes a literal commit query and page bounds without changing recent log reads", async () => {
		const invoke = vi.fn().mockResolvedValue([]);
		const { bridge } = connect({ invoke, send: vi.fn() });
		const search = { query: "修复 [UI]", offset: 50, limit: 51 };
		await bridge.gitLog("/w");
		await bridge.gitLog("/w", search);
		expect(invoke.mock.calls).toEqual([
			["pi:git-log", ["/w"]],
			["pi:git-log", ["/w", search]],
		]);
	});

	it("passes only the session, model identity and desired favorite state to native code", async () => {
		const invoke = vi.fn().mockResolvedValue([]);
		const { bridge } = connect({ invoke, send: vi.fn() });
		const model = { provider: "lab", id: "family/name:high" };
		await bridge.getModelFavorites("oc");
		await bridge.setModelFavorite("oc", model, true);
		await bridge.setModelFavorite("oc", model, false);
		expect(invoke.mock.calls).toEqual([
			["pi:get-model-favorites", ["oc"]],
			["pi:set-model-favorite", ["oc", model, true]],
			["pi:set-model-favorite", ["oc", model, false]],
		]);
	});

	it("preserves deliberate nulls and trims multiple trailing undefined arguments", async () => {
		const invoke = vi.fn().mockResolvedValue(undefined);
		const { bridge } = connect({ invoke, send: vi.fn() });
		await bridge.setDefaultModel(null);
		await bridge.getState(undefined);
		await bridge.openBackground("/s.jsonl", undefined, undefined);
		expect(invoke.mock.calls).toEqual([
			["pi:model-provider-default", [null]],
			["pi:get-state", []],
			["pi:open-background", ["/s.jsonl"]],
		]);
	});
});
