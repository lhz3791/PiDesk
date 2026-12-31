/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { usePiStore } from "../src/renderer/src/app/store";
import { AppUpdateDialog, parseReleaseNotes } from "../src/renderer/src/features/settings/components/AppUpdateDialog";
import { AppVersionButton, RestartAppButton } from "../src/renderer/src/features/settings/components/AppVersionButton";
import { SettingsMenu } from "../src/renderer/src/features/settings/components/SettingsMenu";
import { sessionsIdle } from "../src/renderer/src/features/settings/lib/kernel-idle";
import { DEFAULT_UI_SETTINGS } from "../src/shared/domain/settings";
import { rule } from "./helpers/layout";

describe("settings popover", () => {
	const settings = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/SettingsMenu.tsx", import.meta.url)),
		"utf8",
	);

	it("always continues a failed run instead of offering a switch", () => {
		expect(settings).not.toContain("autoContinue");
		expect("autoContinue" in DEFAULT_UI_SETTINGS).toBe(false);
	});

	it("opens upward from the footer as a popover", () => {
		expect(rule(".rail-popover")).toMatch(/position:\s*absolute/);
		expect(rule(".rail-popover")).toMatch(/bottom:\s*calc\(100% \+ 8px\)/);
		expect(rule(".settings-menu")).toContain("display: flex");
	});

	it("opens each manager from one self-naming row", () => {
		expect(settings).toContain('className="settings-links"');
		expect(settings).toContain("icon: <KernelIcon />");
		expect(settings).not.toContain("setDefaultHarness");
		expect(settings).toContain("setProvidersOpen");
		expect(settings).toContain("setMcpOpen");
		expect(settings).toContain("setSkillsOpen");
		expect(settings).not.toContain("ResourcesDialog");
		expect(settings).not.toContain("EnvironmentDialog");
		expect(settings).not.toContain("WebAccessMenu");
		expect(settings).toMatch(
			/icon: <KernelIcon \/>[\s\S]*icon: <ProviderIcon \/>[\s\S]*icon: <McpIcon \/>[\s\S]*icon: <SkillsIcon \/>[\s\S]*icon: <RemoteIcon \/>/,
		);
		const link = rule(".settings-link");
		expect(link).toMatch(/display:\s*flex/);
		expect(link).toMatch(/align-items:\s*center/);
		expect(rule(".settings-links")).toMatch(/flex-direction:\s*column/);
	});
});

describe("PiDesk updates", () => {
	type Update = ComponentProps<typeof AppVersionButton>["update"];
	const idle: Update = { available: null, busy: null, feedback: null, activate: async () => {} };
	const render = (state: Partial<Update> = {}) =>
		renderToStaticMarkup(
			createElement(AppVersionButton, {
				version: "0.3.9",
				update: { ...idle, ...state },
			}),
		);

	it("offers a separate restart action with or without an available update", () => {
		const restart = (state: Partial<Update>, installing = false) =>
			renderToStaticMarkup(createElement(RestartAppButton, { update: { ...idle, ...state }, installing }));
		for (const available of [null, "发现新版本 0.5.1"]) {
			expect(restart({ available })).toContain(">重启 PiDesk</span>");
			expect(restart({ available })).not.toContain("disabled");
		}
		expect(restart({}, true)).toContain("disabled");
		for (const busy of ["update.checking", "update.installing", "update.restarting", "restart"] as const) {
			expect(restart({ busy })).toContain("disabled");
			expect(render({ busy })).toContain("disabled");
		}
		expect(restart({ busy: "restart" })).toContain(">正在重启…</span>");
		expect(render({ busy: "restart" })).toContain(">检查更新</button>");
	});

	it.each(["pi", "opencode", "codex", "grok"] as const)(
		"guards active %s work but allows restart from history",
		(activeHarness) => {
			const activePath = activeHarness === "pi" ? "/saved.jsonl" : `acp://${activeHarness}/saved`;
			const saved = { ...usePiStore.getInitialState(), activeHarness, activePath, dormant: true };
			expect(sessionsIdle(saved)).toBe(true);
			expect(sessionsIdle({ ...saved, runtimeMissing: true })).toBe(true);
			expect(sessionsIdle({ ...saved, runningSessions: { [activePath]: true } })).toBe(false);
			expect(sessionsIdle({ ...saved, dormant: false, queue: { steering: [], followUp: ["next"] } })).toBe(false);
		},
	);

	it("keeps the version out of the closed sidebar and separate from the check action", () => {
		const closed = renderToStaticMarkup(createElement(SettingsMenu));
		expect(closed).toContain("footer-settings");
		expect(closed).not.toContain("settings-version");
		expect(closed).not.toContain("settings-update-dot");
		expect(render()).toContain("PiDesk v0.3.9</span>");
		expect(render()).toContain(">检查更新</button>");
	});

	it("distinguishes installation from checking and announces progress and failures inline", () => {
		const ready = render({ available: "发现新版本 0.4.0" });
		expect(ready).toContain(">立即更新</button>");
		expect(ready).toContain("发现新版本 0.4.0 · 一键更新并重启");
		for (const busy of ["update.checking", "update.installing", "update.restarting"] as const) {
			expect(render({ busy })).toMatch(/<button [^>]*disabled=""/);
		}
	});

	it("replaces the action label with feedback without adding a row or a hidden update action", () => {
		const current = render({ feedback: { message: "update.upToDate" } });
		expect(current).toContain('aria-live="polite"');
		expect(current).toMatch(/<button [^>]*disabled=""[^>]*>已是最新版本<\/button><\/div>$/);
		expect(current).not.toContain("检查更新");
		const failed = render({ available: "发现新版本 0.4.0", feedback: { message: "update.failed", detail: "Offline" } });
		expect(failed).toContain('title="Offline">更新失败</button>');
		expect(failed).not.toContain("立即更新");
	});

	it("parses release notes and shows version details, notes, progress and errors in the update dialog", () => {
		expect(parseReleaseNotes("## 新增\n- 滑动切换动画\n- 中继分片上传\n\n修复已知问题")).toEqual([
			{ kind: "heading", text: "新增" },
			{ kind: "list", items: ["滑动切换动画", "中继分片上传"] },
			{ kind: "paragraph", text: "修复已知问题" },
		]);
		expect(parseReleaseNotes("   ")).toEqual([]);

		const renderDialog = (overrides: Partial<ComponentProps<typeof AppUpdateDialog>["update"]> = {}) =>
			renderToStaticMarkup(
				createElement(AppUpdateDialog, {
					update: {
						release: {
							status: "available",
							current: "0.5.6",
							latest: "0.5.7",
							notes: "- 修复按钮对齐\n- 增加更新弹窗",
							publishedAt: "2026-12-30T00:00:00Z",
							size: 18 * 1024 * 1024,
						},
						busy: null,
						feedback: null,
						install: async () => {},
						closeDialog: () => {},
						...overrides,
					},
				}),
			);

		const html = renderDialog();
		expect(html).toContain("发现新版本");
		expect(html).toContain("v0.5.6 → v0.5.7");
		expect(html).toContain("发布于 2026-12-30");
		expect(html).toContain("18.0 MB");
		expect(html).toContain("<li>修复按钮对齐</li>");
		expect(html).toContain("<li>增加更新弹窗</li>");
		expect(html).toContain(">稍后</button>");
		expect(html).toContain(">立即更新</button>");

		const emptyNotes = renderDialog({
			release: { status: "available", current: "0.5.6", latest: "0.5.7" },
		});
		expect(emptyNotes).toContain("本次更新未附带详细说明。");

		const installing = renderDialog({ busy: "update.installing" });
		expect(installing).toContain(">正在安装…</button>");
		expect(installing).toMatch(/disabled=""[^>]*>稍后</);

		const failed = renderDialog({ feedback: { message: "update.failed", detail: "Network error" } });
		expect(failed).toContain('role="alert"');
		expect(failed).toContain("更新失败: Network error");
	});
});
