/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AppVersionButton } from "../src/renderer/src/features/settings/components/AppVersionButton";
import { SettingsMenu } from "../src/renderer/src/features/settings/components/SettingsMenu";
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
	const render = (state: Partial<Update> = {}) =>
		renderToStaticMarkup(
			createElement(AppVersionButton, {
				version: "0.3.9",
				update: { available: null, busy: null, feedback: null, activate: async () => {}, ...state },
			}),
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
});
