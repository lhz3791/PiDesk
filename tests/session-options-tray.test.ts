import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
	buildSessionOptionSections,
	SessionOptionsTrayPanel,
} from "../src/renderer/src/features/models/components/SessionOptionsTray";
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
	});

	it("collects and localizes all Codex options (effort, approval, sandbox) without dropping any", () => {
		const configOptions: HarnessConfigOption[] = [
			{
				id: "effort",
				name: "Reasoning effort",
				currentValue: "high",
				options: [
					{ value: "low", name: "low" },
					{ value: "medium", name: "medium" },
					{ value: "high", name: "high" },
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

		const sections = buildSessionOptionSections({
			harness: "codex",
			session: makeSession(),
			thinkingLevels: [],
			configOptions,
			t,
		});

		expect(sections.map((s) => s.id)).toEqual(["effort", "approval", "sandbox"]);
		const html = renderToStaticMarkup(
			createElement(SessionOptionsTrayPanel, {
				sections,
				label: t("composer.sessionOptions"),
				onSelect: vi.fn(),
			}),
		);
		expect(html).toContain('data-kind="tray"');
		expect(html).toContain(t("picker.reasoning"));
		expect(html).toContain(t("picker.approval"));
		expect(html).toContain(t("picker.sandbox"));
		expect(html).toContain(t("picker.approval.onRequest"));
		expect(html).toContain(t("picker.sandbox.workspaceWrite"));
		expect(html).toContain('aria-checked="true" data-current="true"');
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
