import type { HarnessConfigOption, HarnessId } from "@shared/domain/harness";

import { translate, type MessageKey } from "../../../i18n/messages";

type ChoiceLabels = { name: MessageKey; hint?: MessageKey };

const efforts = new Map<string, ChoiceLabels>([
	["default", { name: "picker.effort.default" }],
	["off", { name: "picker.effort.off" }],
	["none", { name: "picker.effort.none" }],
	["minimal", { name: "picker.effort.minimal" }],
	["low", { name: "picker.effort.low" }],
	["medium", { name: "picker.effort.medium" }],
	["high", { name: "picker.effort.high" }],
	["xhigh", { name: "picker.effort.xhigh" }],
	["max", { name: "picker.effort.max" }],
	["ultra", { name: "picker.effort.ultra" }],
]);
const approvals = new Map<string, ChoiceLabels>([
	["on-request", { name: "picker.approval.onRequest" }],
	["untrusted", { name: "picker.approval.untrusted" }],
	["never", { name: "picker.approval.never" }],
]);
const sandboxes = new Map<string, ChoiceLabels>([
	["workspace-write", { name: "picker.sandbox.workspaceWrite" }],
	["read-only", { name: "picker.sandbox.readOnly" }],
	["danger-full-access", { name: "picker.sandbox.fullAccess" }],
]);
const modes = new Map<string, ChoiceLabels>([
	["build", { name: "picker.mode.build", hint: "picker.mode.buildHint" }],
	["plan", { name: "picker.mode.plan", hint: "picker.mode.planHint" }],
]);

function optionLabels(
	harness: HarnessId,
	id: string,
): { title: MessageKey; choices: Map<string, ChoiceLabels> } | undefined {
	if (harness === "codex") {
		if (id === "effort") return { title: "picker.reasoning", choices: efforts };
		if (id === "approval") return { title: "picker.approval", choices: approvals };
		if (id === "sandbox") return { title: "picker.sandbox", choices: sandboxes };
	}
	if (harness === "opencode") {
		if (id === "effort") return { title: "picker.effort", choices: efforts };
		if (id === "mode") return { title: "picker.mode", choices: modes };
	}
}

export function localizeHarnessOption(
	harness: HarnessId,
	option: HarnessConfigOption,
	t: (key: MessageKey) => string,
): HarnessConfigOption {
	const labels = optionLabels(harness, option.id);
	if (!labels) return option;

	return {
		...option,
		name: t(labels.title),
		options: option.options.map((choice) => {
			const label = labels.choices.get(choice.value);
			if (!label) return choice;
			const { name, hint } = label;

			// OpenCode users can override the built-in agents and their descriptions.
			if (
				harness === "opencode" &&
				choice.name.toLowerCase() !== choice.value &&
				choice.name !== translate("en", name)
			) {
				return choice;
			}
			return {
				...choice,
				name: t(name),
				description: hint && choice.description === translate("en", hint) ? t(hint) : choice.description,
			};
		}),
	};
}
