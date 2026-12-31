import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KernelDialog } from "../src/renderer/src/features/settings/components/KernelDialog";
import { kernelsIdle } from "../src/renderer/src/features/settings/lib/kernel-idle";
import { usePiStore } from "../src/renderer/src/app/store";
import { KernelUpdates } from "../src/renderer/src/features/settings/lib/kernel-updates";
import type { KernelUpdate, PiBridge } from "../src/shared/protocol/types";

const rows: KernelUpdate[] = [
	{
		id: "pi",
		method: "pi",
		status: "available",
		current: "1.0.0",
		latest: "1.0.1",
		path: "/user/pi",
		configDir: "/user/.pi/agent",
		automatic: true,
	},
	{
		id: "opencode",
		method: "external",
		status: "available",
		path: "/local/bin/opencode",
		configDir: "/user/.config/opencode",
		automatic: false,
	},
	{
		id: "codex",
		method: "codex",
		status: "available",
		path: "/user/codex",
		configDir: "/user/.codex",
		automatic: false,
	},
	{
		id: "grok",
		method: "grok",
		status: "available",
		current: "2.0.30",
		latest: "2.0.31",
		path: "/user/.grok/bin/grok",
		configDir: "/user/.grok",
		automatic: true,
	},
];

function fixture() {
	const install = vi.fn<PiBridge["installKernelUpdate"]>(async (id) => ({
		status: "installed",
		kernel: { ...rows.find((row) => row.id === id)!, status: "current" },
	}));
	const manager = new KernelUpdates(
		() => ({ checkKernelUpdates: async () => rows, installKernelUpdate: install }),
		vi.fn(),
	);
	return { manager, install };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
describe("kernel manager", () => {
	it("requires all sessions to be idle before sampling", () => {
		const ready = { ...usePiStore.getInitialState(), cwd: "/test", status: "ready" as const };
		expect(kernelsIdle(ready)).toBe(true);
		expect(kernelsIdle({ ...ready, runningSessions: { background: true } })).toBe(false);
		expect(kernelsIdle({ ...ready, opening: {} })).toBe(false);
		expect(kernelsIdle({ ...ready, queue: { steering: [], followUp: ["wait"] } })).toBe(false);
		expect(kernelsIdle({ ...ready, addingKernel: "pi" })).toBe(false);
	});
	it("randomly samples idle events only with opt-in, persists a 12 hour gap and never schedules a poll", async () => {
		vi.useFakeTimers();
		const storage = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => storage.get(key),
			setItem: (key: string, value: string) => storage.set(key, value),
		});
		const checkKernelUpdates = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(rows);
		const installKernelUpdate = fixture().install;
		const make = () => new KernelUpdates(() => ({ checkKernelUpdates, installKernelUpdate }), vi.fn());
		const first = make();
		vi.spyOn(Math, "random").mockReturnValueOnce(0.9).mockReturnValue(0.1);
		await first.idle(false);
		await first.idle(true);
		expect(checkKernelUpdates).not.toHaveBeenCalled();
		await first.idle(true);
		expect(checkKernelUpdates).toHaveBeenCalledTimes(1);
		const second = make();
		vi.advanceTimersByTime(12 * 3600000 - 1);
		await second.idle(true);
		expect(checkKernelUpdates).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		expect(vi.getTimerCount()).toBe(0);
		await second.idle(true);
		expect(checkKernelUpdates).toHaveBeenCalledTimes(2);
		expect(installKernelUpdate.mock.calls).toEqual([
			["pi", true],
			["grok", true],
		]);
		await second.check(false);
		expect(checkKernelUpdates).toHaveBeenCalledTimes(3);
	});
	it("reuses a recent dialog check and retries a pending manual update on idle with auto off", async () => {
		const { manager, install } = fixture();
		const check = vi.spyOn(manager, "check");
		await manager.opened();
		await manager.opened();
		expect(check).toHaveBeenCalledTimes(1);
		install.mockResolvedValueOnce({ status: "busy" });
		await manager.install("codex");
		await manager.idle(false);
		expect(install.mock.calls).toEqual([
			["codex", false],
			["codex", false],
		]);
	});
	it("defers the batch, retries in order and isolates a failed upgrade", async () => {
		const { manager, install } = fixture();
		install.mockResolvedValueOnce({ status: "busy" }).mockRejectedValueOnce(new Error("failed"));
		await manager.check(false);
		expect(install).not.toHaveBeenCalled();
		await manager.install();
		expect(manager.state.waiting).toEqual(["pi", "codex", "grok"]);
		await manager.retry();
		expect(install.mock.calls).toEqual([
			["pi", false],
			["pi", false],
			["codex", false],
			["grok", false],
		]);
		expect(manager.state).toMatchObject({ waiting: [], installed: ["codex", "grok"], failed: ["pi"] });
	});
	it("allows cancellation of deferred automatic updates without cancelling manual requests", async () => {
		const { manager, install } = fixture();
		install.mockResolvedValue({ status: "busy" });
		await manager.check(true);
		expect(manager.state.waiting).toEqual(["pi", "grok"]);
		manager.cancel(true);
		await manager.retry();
		expect(install.mock.calls).toEqual([["pi", true]]);
		await manager.install("codex");
		manager.cancel(true);
		expect(manager.state.waiting).toEqual(["codex"]);
		manager.cancel();
		expect(manager.state.waiting).toEqual([]);
	});
	it("respects a toggle change while a check is in progress", async () => {
		const { manager, install } = fixture();
		const check = manager.check(true);
		manager.cancel(true);
		await check;
		expect(install).not.toHaveBeenCalled();
		const manual = manager.check(false);
		await manager.check(true);
		await manual;
		expect(install.mock.calls).toEqual([
			["pi", true],
			["grok", true],
		]);
	});
	it("offers first installation only on missing rows and immediately shows a verified CLI", async () => {
		const { manager, install } = fixture();
		await manager.check(false);
		const render = () =>
			renderToStaticMarkup(
				createElement(KernelDialog, { updates: { manager, state: manager.state, auto: false }, onClose: vi.fn() }),
			);
		manager.added({ id: "codex", method: "external", status: "missing", automatic: false });
		manager.added({ id: "grok", method: "external", status: "missing", automatic: false });
		expect(render()).toContain('aria-label="安装 Codex CLI"');
		expect(render()).toContain('aria-label="安装 Grok Build"');
		expect(render()).not.toContain('aria-label="打开 Codex CLI 的配置目录"');
		expect(render()).not.toContain('aria-label="打开 Grok Build 的配置目录"');
		expect(render()).toMatch(/<input (?=[^>]*disabled="")(?=[^>]*value="codex")[^>]*>/);
		expect(render()).toMatch(/<input (?=[^>]*disabled="")(?=[^>]*value="grok")[^>]*>/);
		expect(render()).not.toContain('aria-label="安装 Pi"');
		manager.added({ id: "codex", method: "npm", status: "current", current: "0.180.0", automatic: true });
		manager.added({ id: "grok", method: "grok", status: "current", current: "2.0.31", automatic: true });
		expect(render()).toContain("0.180.0");
		expect(render()).toContain("2.0.31");
		expect(render()).toContain('aria-label="打开 Codex CLI 的配置目录"');
		expect(render()).toContain('aria-label="打开 Grok Build 的配置目录"');
		expect(render()).not.toContain('aria-label="安装 Codex CLI"');
		expect(render()).not.toContain('aria-label="安装 Grok Build"');
		expect(install).not.toHaveBeenCalled();
	});
	it("shows configuration directories in folder tooltips and only offers supported actions", async () => {
		const { manager } = fixture();
		await manager.check(false);
		const html = renderToStaticMarkup(
			createElement(KernelDialog, { updates: { manager, state: manager.state, auto: false }, onClose: vi.fn() }),
		);
		for (const text of [
			"内核管理",
			"全部更新",
			"→ 1.0.1",
			'aria-label="打开 Pi 的配置目录"',
			"空闲时自动更新",
			'role="group" aria-label="默认内核"',
			'aria-checked="false"',
			"更新 Codex CLI",
			"更新 Grok Build",
			"更新 Pi",
		])
			expect(html).toContain(text);
		expect(html.match(/type="radio"/g)).toHaveLength(4);
		expect(html.match(/class="kernel-default"/g)).toHaveLength(1);
		expect(html).toMatch(/<input (?=[^>]*checked="")(?=[^>]*value="pi")[^>]*>/);
		expect(html).toContain('title="打开 Pi 的配置目录\n/user/.pi/agent"');
		expect(html).toContain('title="打开 OpenCode 的配置目录\n/user/.config/opencode"');
		expect(html).toContain('title="打开 Codex CLI 的配置目录\n/user/.codex"');
		expect(html).toContain('title="打开 Grok Build 的配置目录\n/user/.grok"');
		expect(html).not.toContain("aria-expanded");
		expect(html).not.toContain('class="kernel-path"');
		expect(html).not.toContain("settings-choices");
		expect(html).not.toContain("更新 OpenCode");
		expect(html).not.toContain("/user/pi");
		expect(html).not.toContain("pi update");
		expect(html).not.toContain("/local/bin/opencode");
	});
});
