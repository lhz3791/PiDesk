import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CodexFastModeButton } from "../src/renderer/src/features/models/components/CodexFastModeButton";
import { SessionOptionsTray } from "../src/renderer/src/features/models/components/SessionOptionsTray";
import { localizeHarnessOption } from "../src/renderer/src/features/models/lib/harness-options";
import { translate, type MessageKey } from "../src/renderer/src/i18n/messages";
import type { HarnessConfigOption, HarnessId } from "../src/shared/domain/harness";
import type { Locale } from "../src/shared/domain/settings";

const state = vi.hoisted(() => ({
	activeHarness: "codex" as HarnessId,
	locale: "zh" as Locale,
	configOptions: [] as HarnessConfigOption[],
	session: { thinkingLevel: "xhigh" },
	thinkingLevels: ["high", "xhigh"],
}));
vi.mock("../src/renderer/src/app/store", () => ({
	usePiStore: (selector: (store: typeof state) => unknown) => selector(state),
}));
vi.mock("../src/renderer/src/app/settings-store", () => ({
	useUiStore: (selector: (store: typeof state) => unknown) => selector(state),
}));

const renderOptions = () => renderToStaticMarkup(createElement(SessionOptionsTray, {}));
const zh = (key: MessageKey) => translate("zh", key);

describe("localized harness pickers", () => {
	it("groups Codex permissions and keeps their current values and warnings visible on the trigger", () => {
		state.activeHarness = "codex";
		state.locale = "zh";
		const option = (id: string, value: string) => ({
			id,
			name: id,
			currentValue: value,
			options: [{ value, name: value }],
		});
		const render = () => renderToStaticMarkup(createElement(SessionOptionsTray, { permissionsOnly: true }));
		const effort = option("effort", "high");
		const approval = option("approval", "on-request");
		const sandbox = option("sandbox", "workspace-write");
		state.configOptions = [effort];
		expect(render()).toBe("");
		state.configOptions = [
			{ ...approval, currentValue: "" },
			{ ...sandbox, currentValue: "" },
		];
		expect(render()).toContain('title="审批策略: 未提供 · 沙箱权限: 未提供"');
		expect(render()).toContain('data-tone="muted"');
		state.configOptions = [effort, approval, sandbox];
		const options = renderOptions();
		expect(options).toContain('data-option-id="effort"');
		expect(options).not.toMatch(/data-option-id="(approval|sandbox)"/);
		expect(render()).toContain('aria-label="权限策略"');
		expect(render()).toContain('title="审批策略: 按需询问 · 沙箱权限: 工作区可写"');
		expect(render()).toContain('data-tone="accent"');
		for (const [policy, readOnly, workspace, full] of [
			["untrusted", "success", "muted", "warning"],
			["on-request", "muted", "accent", "alert"],
			["never", "warning", "alert", "danger"],
		] as const) {
			for (const [access, tone] of [
				["read-only", readOnly],
				["workspace-write", workspace],
				["danger-full-access", full],
			] as const) {
				state.configOptions = [option("approval", policy), option("sandbox", access)];
				const html = render();
				expect(html).toContain(`data-tone="${tone}"`);
				expect(html.includes('stroke-width="2.4"')).toBe(policy === "never" || access === "danger-full-access");
			}
		}
		for (const setting of [option("approval", "never"), option("sandbox", "danger-full-access")]) {
			state.configOptions = [setting];
			expect(render()).toMatch(/data-tone="(warning|alert)"/);
		}
		state.locale = "en";
		expect(render()).toContain('title="Sandbox: Full access"');
	});

	it.each(["pi", "opencode"] as const)("hides the shield for %s without native permission options", (harness) => {
		state.activeHarness = harness;
		state.locale = "zh";
		for (const mode of ["build", "plan"]) {
			state.configOptions = [{ id: "mode", name: "Mode", currentValue: mode, options: [{ name: mode, value: mode }] }];
			expect(renderOptions()).toContain('data-option-id="mode"');
			const html = renderToStaticMarkup(createElement(SessionOptionsTray, { permissionsOnly: true }));
			expect(html).toBe("");
		}
	});

	it("uses the reported OpenCode permission option independently of the selected agent", () => {
		state.activeHarness = "opencode";
		state.locale = "en";
		for (const [value, tone] of [
			["ask", "accent"],
			["allow", "warning"],
			["custom", "muted"],
		] as const) {
			const option = { id: "permission", name: "Permissions", currentValue: value, options: [{ value, name: value }] };
			state.configOptions = [option];
			expect(renderOptions()).toBe("");
			const html = renderToStaticMarkup(createElement(SessionOptionsTray, { permissionsOnly: true }));
			expect(html).toContain('title="Permissions: ' + value + '"');
			expect(html).toContain('data-tone="' + tone + '"');
		}
	});

	it("reflects the saved OpenCode session rule on the shield", () => {
		state.activeHarness = "opencode";
		state.locale = "zh";
		for (const [value, tone] of [
			["default", "muted"],
			["ask", "accent"],
			["allow", "danger"],
			["deny", "success"],
			["custom", "muted"],
		] as const) {
			const option = { id: "sessionPermissions", name: "Session policy", currentValue: value, options: [] };
			state.configOptions = [option];
			expect(renderOptions()).toBe("");
			const html = renderToStaticMarkup(createElement(SessionOptionsTray, { permissionsOnly: true }));
			expect(html).toContain('data-tone="' + tone + '"');
			expect(html.includes('stroke-width="2.4"')).toBe(value === "allow");
		}
	});

	it.each(["pi", "opencode", "codex"] as const)(
		"only shows the dedicated fast mode button for supported Codex sessions (%s)",
		(harness) => {
			state.activeHarness = harness;
			state.locale = "zh";
			const render = (disabled = false) => renderToStaticMarkup(createElement(CodexFastModeButton, { disabled }));
			state.configOptions = [];
			expect(render()).toBe("");
			for (const currentValue of ["off", "on"]) {
				state.configOptions = [{ id: "fastMode", name: "Fast mode", currentValue, options: [] }];
				if (harness !== "codex") {
					expect(render()).toBe("");
					continue;
				}
				const html = render();
				expect(html).toContain('aria-label="倍速模式"');
				expect(html).toContain('width="14" height="14"');
				expect(html).toContain(`aria-pressed="${currentValue === "on"}"`);
				expect(html).toContain(currentValue === "on" ? 'title="已开启倍速"' : 'title="已关闭倍速"');
				expect(html.includes('fill="currentColor"')).toBe(currentValue === "on");
				expect(render(true)).toContain("disabled");
				state.locale = "en";
				expect(render()).toContain('aria-label="Fast mode"');
				expect(render()).toContain(`title="Fast mode ${currentValue}"`);
				state.locale = "zh";
			}
		},
	);

	it("localizes the current Pi thinking level on desktop", () => {
		state.activeHarness = "pi";
		state.configOptions = [];
		state.locale = "zh";
		const html = renderOptions();
		expect(html).toContain('data-option-id="thinking"');
		expect(html).toContain("<span>超高</span>");
		expect(html).toContain('title="思考级别: 超高"');
		state.locale = "en";
		expect(renderOptions()).toContain("<span>Extra high</span>");
	});

	it.each([
		["codex", "effort", "Reasoning", "high", "High", "推理强度", "高"],
		["codex", "effort", "Reasoning", "persistent", "Persistent", "推理强度", "持续"],
		["codex", "approval", "Approval", "never", "Never ask", "审批策略", "从不询问"],
		["codex", "sandbox", "Sandbox", "danger-full-access", "Full access", "沙箱权限", "完全访问"],
		["opencode", "mode", "Session Mode", "build", "Build", "会话模式", "构建"],
		["opencode", "mode", "Session Mode", "plan", "Plan", "会话模式", "规划"],
		["opencode", "effort", "Effort", "default", "Default", "推理强度", "默认"],
	] as const)("renders the %s %s button for %s in both languages", (harness, id, name, value, label, title, text) => {
		state.activeHarness = harness;
		state.configOptions = [{ id, name, currentValue: value, options: [{ value, name: label }] }];
		const permissionsOnly = id === "approval" || id === "sandbox";
		for (const [locale, heading, choice] of [
			["zh", title, text],
			["en", name, label],
		] as const) {
			state.locale = locale;
			const html = renderToStaticMarkup(createElement(SessionOptionsTray, { permissionsOnly }));
			expect(html).toContain(`title="${heading}: ${choice}"`);
			if (!permissionsOnly) {
				expect(html).toContain(`title="${heading}"`);
				expect(html).toContain(`<span>${choice}</span>`);
			}
		}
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

	it("localizes Grok Build mode, reasoning effort, fast mode, and permission shield", () => {
		state.activeHarness = "grok";
		state.locale = "zh";
		state.configOptions = [
			{
				id: "mode",
				category: "mode",
				name: "Mode",
				currentValue: "default",
				options: [
					{ value: "default", name: "Agent" },
					{ value: "plan", name: "Plan" },
					{ value: "ask", name: "Ask" },
				],
			},
			{
				id: "reasoning_effort",
				category: "thought_level",
				name: "Reasoning Effort",
				currentValue: "high",
				options: [{ value: "high", name: "High" }],
			},
			{
				id: "fast",
				category: "other",
				name: "Speed",
				currentValue: "true",
				options: [
					{ value: "false", name: "Standard" },
					{ value: "true", name: "Fast" },
				],
			},
			{
				id: "permissionMode",
				category: "other",
				name: "Approval",
				currentValue: "always-approve",
				options: [
					{ value: "ask", name: "Ask" },
					{ value: "auto", name: "Auto" },
					{ value: "always-approve", name: "Always allow" },
				],
			},
		];
		const optionsHtml = renderOptions();
		expect(optionsHtml).toContain('data-option-id="mode"');
		expect(optionsHtml).toContain("<span>代理</span>");
		expect(optionsHtml).toContain('data-option-id="reasoning_effort"');
		expect(optionsHtml).toContain("<span>高</span>");
		expect(optionsHtml).not.toContain('data-option-id="fast"');
		expect(optionsHtml).not.toContain('data-option-id="permissionMode"');

		const fastHtml = renderToStaticMarkup(createElement(CodexFastModeButton, { disabled: false }));
		expect(fastHtml).toContain('aria-pressed="true"');
		expect(fastHtml).toContain('fill="currentColor"');

		const shieldHtml = renderToStaticMarkup(createElement(SessionOptionsTray, { permissionsOnly: true }));
		expect(shieldHtml).toContain('data-tone="danger"');
		expect(shieldHtml).toContain('title="审批策略: 始终允许"');
		expect(shieldHtml).toContain('stroke-width="2.4"');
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
