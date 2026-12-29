import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SessionOptionsTrayPanel } from "../src/renderer/src/features/models/components/HarnessOptionControl";
import { buildSessionOptionSections } from "../src/renderer/src/features/models/components/SessionOptionsTray";
import { translate, type MessageKey } from "../src/renderer/src/i18n/messages";
import type { HarnessConfigOption, SessionState } from "../src/shared/protocol/types";

const t = (key: MessageKey) => translate("zh", key);

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
	return {
		sessionId: "s1",
		sessionName: "Test",
		model: {
			provider: "deepseek",
			id: "deepseek-v4",
			name: "DeepSeek V4.1 Flash",
			api: "openai-completions",
			input: ["text"],
			contextWindow: 128000,
			maxTokens: 8192,
			reasoning: true,
		},
		thinkingLevel: "high",
		isStreaming: false,
		isCompacting: false,
		autoCompactionEnabled: true,
		messageCount: 1,
		pendingMessageCount: 0,
		...overrides,
	};
}

describe("SessionOptionsTray", () => {
	it("groups Pi aliases by provider effort and highlights a restored alias using the native choice", () => {
		const session = makeSession({ thinkingLevel: "minimal" });
		session.model = { ...session.model!, thinkingLevelMap: { off: null, minimal: "low", low: "low" } };
		const sections = buildSessionOptionSections({
			harness: "pi",
			session,
			thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
			configOptions: [],
			t,
		});
		expect(sections[0]?.choices.map(({ value, name }) => [value, name])).toEqual([
			["low", "低"],
			["medium", "中"],
			["high", "高"],
			["xhigh", "超高"],
			["max", "最高"],
		]);
		expect(sections[0]?.currentValue).toBe("low");
		expect(session.thinkingLevel).toBe("minimal");
	});

	it("keeps native Pi inputs for provider-only efforts and preserves levels when no mapping is reported", () => {
		const session = makeSession({ thinkingLevel: "minimal" });
		const options = () =>
			buildSessionOptionSections({
				harness: "pi",
				session,
				thinkingLevels: ["off", "minimal", "low", "high"],
				configOptions: [],
				t,
			});
		expect(options()[0]?.choices.map(({ name }) => name)).toEqual(["关闭", "极低", "低", "高"]);
		session.model = { ...session.model!, thinkingLevelMap: { off: "none", minimal: "low", low: null, high: "ultra" } };
		expect(options()[0]).toMatchObject({
			currentValue: "minimal",
			choices: [
				{ value: "off", name: "无" },
				{ value: "minimal", name: "低" },
				{ value: "high", name: "极高" },
			],
		});
		session.model.thinkingLevelMap = { off: null, minimal: null, low: null, high: null };
		expect(options()).toEqual([]);
	});

	it("collects Pi thinking levels without duplicating model or thinking config options", () => {
		const sections = buildSessionOptionSections({
			harness: "pi",
			session: makeSession({ thinkingLevel: "high" }),
			thinkingLevels: ["off", "low", "medium", "high"],
			configOptions: [
				{
					id: "model",
					category: "model",
					name: "Model",
					currentValue: "deepseek-v4",
					options: [{ value: "deepseek-v4", name: "DeepSeek V4.1 Flash" }],
				},
				{
					id: "thinking",
					name: "Thinking",
					currentValue: "high",
					options: [{ value: "high", name: "high" }],
				},
			],
			t,
		});

		expect(sections).toHaveLength(1);
		expect(sections[0]).toMatchObject({
			id: "thinking",
			name: "思考级别",
			currentValue: "high",
		});
		expect(sections[0]?.choices.map((c) => c.value)).toEqual(["off", "low", "medium", "high"]);
		expect(sections[0]?.choices.map((c) => c.name)).toEqual(["关闭", "低", "中", "高"]);
		const html = renderToStaticMarkup(
			createElement(SessionOptionsTrayPanel, { sections, label: t("composer.sessionOptions"), onSelect: vi.fn() }),
		);
		expect(html).toContain('data-compact="true"');
		expect(html).toContain('type="radio"');
		expect(html).toContain('value="high"');
		expect(html).toContain("<span>高</span>");
	});

	it("collects and localizes all Codex options (effort, approval, sandbox) without dropping any", () => {
		const configOptions: HarnessConfigOption[] = [
			// The fast mode button remains visible beside the model even in narrow layouts.
			{
				id: "fastMode",
				name: "Fast mode",
				currentValue: "on",
				options: [
					{ value: "on", name: "On" },
					{ value: "off", name: "Off" },
				],
			},
			{
				id: "effort",
				name: "Reasoning effort",
				currentValue: "high",
				options: [
					{ value: "low", name: "low" },
					{ value: "medium", name: "medium" },
					{ value: "high", name: "high" },
					{ value: "persistent", name: "Persistent" },
				],
			},
			{
				id: "approval",
				name: "Approval",
				currentValue: "on-request",
				options: [
					{ value: "on-request", name: "on-request" },
					{ value: "untrusted", name: "untrusted" },
					{ value: "never", name: "never" },
				],
			},
			{
				id: "sandbox",
				name: "Sandbox",
				currentValue: "workspace-write",
				options: [
					{ value: "workspace-write", name: "workspace-write" },
					{ value: "read-only", name: "read-only" },
					{ value: "danger-full-access", name: "danger-full-access" },
				],
			},
		];

		const params = { harness: "codex" as const, session: makeSession(), thinkingLevels: [], configOptions, t };
		const tray = buildSessionOptionSections(params);
		expect(tray.map((s) => s.id)).toEqual(["effort"]);
		expect(tray[0]?.name).toBe(t("picker.reasoning"));
		expect(tray[0]?.choices).toContainEqual(expect.objectContaining({ value: "persistent", name: "持续" }));
		const sections = buildSessionOptionSections({ ...params, permissionsOnly: true });
		expect(sections.map((s) => s.id)).toEqual(["approval", "sandbox"]);
		const html = renderToStaticMarkup(
			createElement(SessionOptionsTrayPanel, {
				sections,
				label: t("composer.sessionOptions"),
				onSelect: vi.fn(),
			}),
		);
		expect(html).toContain('data-kind="tray"');
		expect(html).not.toContain('data-compact="true"');
		expect(html).not.toContain(t("picker.reasoning"));
		expect(html).toContain(t("picker.approval"));
		expect(html).toContain(t("picker.sandbox"));
		expect(html).toContain(t("picker.approval.onRequest"));
		expect(html).toContain(t("picker.sandbox.workspaceWrite"));
		expect(html.match(/type="radio"/g)).toHaveLength(6);
		const groups = html.split('role="radiogroup"').slice(1);
		expect(groups).toHaveLength(2);
		const names = groups.map((group) => {
			expect(group.match(/checked=""/g)).toHaveLength(1);
			const names = Array.from(group.matchAll(/name="([^"]+)"/g), (match) => match[1]);
			expect(names).toHaveLength(3);
			expect(new Set(names).size).toBe(1);
			return names[0];
		});
		expect(names[0]).not.toBe(names[1]);
		expect(html).not.toContain("session-options-value");
	});

	it("collects and localizes OpenCode mode and effort options with descriptions", () => {
		const configOptions: HarnessConfigOption[] = [
			{
				id: "mode",
				name: "Mode",
				currentValue: "build",
				options: [
					{ value: "build", name: "Build", description: "Edit files and run commands" },
					{ value: "plan", name: "Plan", description: "Read-only planning" },
				],
			},
			{
				id: "effort",
				name: "Effort",
				currentValue: "medium",
				options: [
					{ value: "low", name: "low" },
					{ value: "medium", name: "medium" },
					{ value: "high", name: "high" },
				],
			},
		];

		const sections = buildSessionOptionSections({
			harness: "opencode",
			session: makeSession(),
			thinkingLevels: [],
			configOptions,
			t,
		});

		expect(sections.map((s) => s.id)).toEqual(["mode", "effort"]);
		expect(sections[0]?.name).toBe(t("picker.mode"));
		expect(sections[1]?.name).toBe(t("picker.effort"));
	});

	it("offers OpenCode session presets separately from modes and preserves custom rules", () => {
		const build = (currentValue: string) =>
			buildSessionOptionSections({
				harness: "opencode",
				session: makeSession(),
				thinkingLevels: [],
				permissionsOnly: true,
				t,
				configOptions: [
					{ id: "mode", name: "Mode", currentValue: "plan", options: [{ value: "plan", name: "Plan" }] },
					{
						id: "sessionPermissions",
						name: "Session policy",
						currentValue,
						options:
							currentValue === "custom"
								? []
								: ["default", "ask", "deny", "allow"].map((value) => ({ value, name: value })),
					},
				],
			});
		const sections = build("ask");
		expect(sections).toHaveLength(1);
		expect(sections[0]?.choices.map((item) => item.name)).toEqual(["默认", "询问", "拒绝", "允许"]);
		const presets = renderToStaticMarkup(
			createElement(SessionOptionsTrayPanel, {
				sections,
				label: t("composer.permissions"),
				onSelect: vi.fn(),
			}),
		);
		expect(presets.match(/type="radio"/g)).toHaveLength(4);
		expect(presets.match(/checked=""/g)).toHaveLength(1);
		expect(presets).not.toMatch(/跟随默认|当前会话|session-permission-detail/);
		const html = renderToStaticMarkup(
			createElement(SessionOptionsTrayPanel, {
				sections: build("custom"),
				label: t("composer.permissions"),
				onSelect: vi.fn(),
			}),
		);
		expect(html).toContain(t("permission.custom"));
		expect(html).not.toMatch(/<button|<input|role="radio|session-permission-detail/);
	});

	it.each(["pi", "opencode", "codex"] as const)(
		"omits %s thinking and mode choices from the permissions panel",
		(harness) => {
			const sections = buildSessionOptionSections({
				harness,
				session: makeSession(),
				thinkingLevels: ["high"],
				configOptions: [{ id: "mode", name: "Mode", currentValue: "plan", options: [{ value: "plan", name: "Plan" }] }],
				permissionsOnly: true,
				t,
			});
			expect(sections).toEqual([]);
		},
	);

	it("returns no sections when a kernel exposes only the model picker", () => {
		const sections = buildSessionOptionSections({
			harness: "opencode",
			session: makeSession(),
			thinkingLevels: [],
			configOptions: [
				{
					id: "model",
					category: "model",
					name: "Model",
					currentValue: "m1",
					options: [{ value: "m1", name: "Model 1" }],
				},
			],
			t,
		});
		expect(sections).toEqual([]);
	});
});
