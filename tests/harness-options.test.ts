import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HarnessOptionControl } from "../src/renderer/src/features/models/components/HarnessOptionControl";
import { localizeHarnessOption } from "../src/renderer/src/features/models/lib/harness-options";
import { translate, type MessageKey } from "../src/renderer/src/i18n/messages";
import type { HarnessConfigOption, HarnessId } from "../src/shared/domain/harness";
import type { Locale } from "../src/shared/domain/settings";

const state = vi.hoisted(() => ({ activeHarness: "codex" as HarnessId, locale: "zh" as Locale }));
vi.mock("../src/renderer/src/app/store", () => ({
	usePiStore: (selector: (store: typeof state) => unknown) => selector(state),
}));
vi.mock("../src/renderer/src/app/settings-store", () => ({
	useUiStore: (selector: (store: typeof state) => unknown) => selector(state),
}));

const zh = (key: MessageKey) => translate("zh", key);

describe("localized harness pickers", () => {
	it.each([
		["codex", "effort", "Reasoning", "high", "High", "推理强度", "高"],
		["codex", "approval", "Approval", "never", "Never ask", "审批策略", "从不询问"],
		["codex", "sandbox", "Sandbox", "danger-full-access", "Full access", "沙箱权限", "完全访问"],
		["opencode", "mode", "Session Mode", "build", "Build", "会话模式", "构建"],
		["opencode", "mode", "Session Mode", "plan", "Plan", "会话模式", "规划"],
		["opencode", "effort", "Effort", "default", "Default", "推理强度", "默认"],
	] as const)("renders the %s %s button for %s in both languages", (harness, id, name, value, label, title, text) => {
		state.activeHarness = harness;
		const option = { id, name, currentValue: value, options: [{ value, name: label }] };
		const render = () => renderToStaticMarkup(createElement(HarnessOptionControl, { option }));
		state.locale = "zh";
		const chinese = render();
		expect(chinese).toContain(`title="${title}"`);
		expect(chinese).toContain(`<span>${text}</span>`);
		state.locale = "en";
		const english = render();
		expect(english).toContain(`title="${name}"`);
		expect(english).toContain(`<span>${label}</span>`);
	});

	it("translates built-in mode hints without replacing custom agents or instructions", () => {
		const option: HarnessConfigOption = {
			id: "mode",
			name: "Session Mode",
			currentValue: "plan",
			options: [
				{
					value: "build",
					name: "Build",
					description: "The default agent. Executes tools based on configured permissions.",
				},
				{ value: "plan", name: "Plan", description: "Use the team checklist" },
				{ value: "review", name: "Team review", description: "Review the diff" },
			],
		};
		const localized = localizeHarnessOption("opencode", option, zh);
		expect(localized.currentValue).toBe("plan");
		expect(localized.options).toEqual([
			{ value: "build", name: "构建", description: "默认智能体，按已配置的权限执行工具。" },
			{ value: "plan", name: "规划", description: "Use the team checklist" },
			option.options[2],
		]);
		expect(option.options[0]?.name).toBe("Build");
		expect(localizeHarnessOption("codex", option, zh)).toBe(option);
		expect(localizeHarnessOption("gemini", option, zh)).toBe(option);
	});

	it("keeps model names and unknown values intact while translating ACP effort choices", () => {
		const option = {
			id: "effort",
			name: "Effort",
			currentValue: "xhigh",
			options: [
				{ value: "none", name: "None" },
				{ value: "xhigh", name: "Xhigh" },
				{ value: "custom", name: "Custom" },
			],
		};
		expect(localizeHarnessOption("opencode", option, zh).options.map(({ name }) => name)).toEqual([
			"无",
			"超高",
			"Custom",
		]);
		const model = { ...option, id: "model", name: "Model" };
		expect(localizeHarnessOption("opencode", model, zh)).toBe(model);
	});
});
