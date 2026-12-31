import type { HarnessConfigOption, HarnessId } from "@shared/domain/harness";
import type { SessionState, ThinkingLevel } from "@shared/protocol/types";

import { translate, type MessageKey } from "../../../i18n/messages";

type ChoiceLabels = { name: MessageKey; hint?: MessageKey };

/** Dedicated controls stay outside both the inline pickers and the narrow tray. */
export function isPickerOption(harness: HarnessId, option: HarnessConfigOption): boolean {
	return (
		option.category !== "model" &&
		!(harness === "pi" && option.id === "thinking") &&
		!(harness === "codex" && option.id === "fastMode") &&
		!(harness === "grok" && option.id === "fast")
	);
}

// ACP modes can change agents and tools. Only explicit permission options belong here.
export function isPermissionOption(harness: HarnessId, id: string): boolean {
	if (harness === "codex") return id === "approval" || id === "sandbox";
	if (harness === "grok") return id === "permissionMode";
	return (
		harness === "opencode" && ["sessionPermissions", "permission", "permissions", "approval", "sandbox"].includes(id)
	);
}

// Each row and column uses distinct tones so a change to either setting is visible.
export function codexPermissionTone(approval?: string, sandbox?: string) {
	const full = sandbox === "danger-full-access";
	const readOnly = sandbox === "read-only";
	if (!full && !readOnly && sandbox !== "workspace-write") return approval === "never" ? "warning" : "muted";
	switch (approval) {
		case "untrusted":
			return full ? "warning" : readOnly ? "success" : "muted";
		case "on-request":
			return full ? "alert" : readOnly ? "muted" : "accent";
		case "never":
			return full ? "danger" : readOnly ? "warning" : "alert";
		default:
			return full ? "warning" : "muted";
	}
}

export function permissionTone(harness: HarnessId, options: HarnessConfigOption[]) {
	const value = (id: string) => options.find((option) => option.id === id)?.currentValue;
	if (harness === "codex") return codexPermissionTone(value("approval"), value("sandbox"));
	if (harness === "grok") {
		const mode = value("permissionMode");
		if (mode === "always-approve") return "danger";
		if (mode === "auto") return "accent";
		return "muted";
	}
	if (harness === "opencode") {
		const rule = value("sessionPermissions");
		if (rule === "allow") return "danger";
		if (rule === "deny") return "success";
		if (rule === "ask") return "accent";
		const policy = value("permission") ?? value("permissions") ?? value("approval");
		if (value("sandbox") === "danger-full-access" || policy === "allow" || policy === "never") return "warning";
		if (policy === "ask" || policy === "on-request") return "accent";
	}
	return "muted";
}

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
	["persistent", { name: "picker.effort.persistent" }],
]);

function thinkingLevelLabel(level: string, t: (key: MessageKey) => string): string {
	const label = efforts.get(level);
	return label ? t(label.name) : level;
}

export function piThinkingOptions(session: SessionState, levels: ThinkingLevel[], t: (key: MessageKey) => string) {
	const mapping = session.model?.thinkingLevelMap;
	const effortOf = (level: ThinkingLevel) => {
		const mapped = mapping?.[level];
		if (mapped === null) return null;
		return typeof mapped === "string" && mapped ? mapped : level;
	};

	// Pi accepts native levels, not arbitrary provider efforts. Prefer a matching
	// native level over an alias, while keeping the order reported by Pi.
	const nativeLevels = new Map<string, ThinkingLevel>();
	for (const level of levels) {
		const effort = effortOf(level);
		if (effort === null) continue;
		if (effort === level || !nativeLevels.has(effort)) nativeLevels.set(effort, level);
	}
	const current = effortOf(session.thinkingLevel);
	return {
		currentValue:
			current === null ? t("permission.unknown") : (nativeLevels.get(current) ?? thinkingLevelLabel(current, t)),
		choices: Array.from(nativeLevels, ([effort, value]) => ({ value, name: thinkingLevelLabel(effort, t) })),
	};
}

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
const sessionPermissions = new Map<string, ChoiceLabels>([
	["default", { name: "permission.default" }],
	["ask", { name: "permission.ask" }],
	["allow", { name: "permission.allow" }],
	["deny", { name: "permission.deny" }],
]);
const modes = new Map<string, ChoiceLabels>([
	["build", { name: "picker.mode.build", hint: "picker.mode.buildHint" }],
	["plan", { name: "picker.mode.plan", hint: "picker.mode.planHint" }],
]);
const grokModes = new Map<string, ChoiceLabels>([
	["default", { name: "picker.mode.agent" }],
	["plan", { name: "picker.mode.plan" }],
	["ask", { name: "picker.mode.ask" }],
]);
const grokPermissions = new Map<string, ChoiceLabels>([
	["ask", { name: "permission.ask" }],
	["auto", { name: "permission.auto" }],
	["always-approve", { name: "permission.allowAlways" }],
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
		if (id === "sessionPermissions") return { title: "picker.approval", choices: sessionPermissions };
		if (id === "mode") return { title: "picker.mode", choices: modes };
	}
	if (harness === "grok") {
		if (id === "reasoning_effort") return { title: "picker.reasoning", choices: efforts };
		if (id === "mode") return { title: "picker.mode", choices: grokModes };
		if (id === "permissionMode") return { title: "picker.approval", choices: grokPermissions };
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
