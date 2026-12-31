import type { MessageKey, MessageParams } from "../../../i18n";

type Translator = (key: MessageKey, params?: MessageParams) => string;

// Only translate standard labels and known provider templates. A provider can
// use the same kind for different scopes, such as one command or all bash.
const exactLabels = new Map<string, MessageKey>([
	["allow once", "permission.allowOnce"],
	["allow", "permission.allow"],
	["allow for session", "permission.allowSession"],
	["allow for this session", "permission.allowSession"],
	["allow always", "permission.allowAlways"],
	["always allow", "permission.allowAlways"],
	["deny", "permission.deny"],
	["deny once", "permission.denyOnce"],
	["deny & stop", "permission.denyStop"],
	["reject", "permission.reject"],
	["reject once", "permission.denyOnce"],
	["reject always", "permission.denyAlways"],
	["always reject", "permission.denyAlways"],
	["always deny", "permission.denyAlways"],
	// Grok ACP exact phrases
	["yes", "permission.allow"],
	["yes, proceed", "permission.yesProceed"],
	["yes, allow once", "permission.allowOnce"],
	["yes, send once", "permission.yesSendOnce"],
	["yes, run this subagent", "permission.yesRunSubagent"],
	["yes, save draft", "permission.yesSaveDraft"],
	["yes, and don't ask again for bash commands", "permission.allowBashAlways"],
	["yes, and don't ask again for anything (always-approve mode)", "permission.allowEverything"],
	["yes, allow edits in this folder and memory for this session", "permission.allowEditsSession"],
	["no, and don't ask again for this command", "permission.rejectCommandAlways"],
	["no, reject (type to add feedback)", "permission.rejectWithFeedback"],
]);

// Checked only after exactLabels so fixed phrases win over generic prefixes.
const parameterizedLabels: Array<[RegExp, MessageKey]> = [
	[/^always allow:\s*(.+)$/i, "permission.alwaysAllowTarget"],
	[/^never allow:\s*(.+)$/i, "permission.neverAllowTarget"],
	[/^yes,\s*always allow\s+(.+)$/i, "permission.yesAlwaysAllowTarget"],
	[/^no,\s*never allow\s+(.+)$/i, "permission.noNeverAllowTarget"],
	[/^yes,\s*allow edits in\s+(.+)$/i, "permission.allowEditsTarget"],
	[/^yes,\s*and don't ask again for\s+(.+)$/i, "permission.allowDontAskTarget"],
	[/^no,\s*and don't ask again for\s+(.+)$/i, "permission.rejectDontAskTarget"],
	[/^no,\s*and tell\s+(.+?)\s+what to do differently$/i, "permission.rejectTellAgent"],
];

const titles = new Map<string, MessageKey>([
	["Permission required", "dialog.permissionTitle"],
	["Allow command execution", "permission.command"],
	["Allow file changes", "permission.files"],
	["Allow additional permissions", "permission.additional"],
	["Allow patch", "permission.patch"],
]);

export function permissionTitleKey(title?: string): MessageKey | undefined {
	return titles.get(title ?? "");
}

export function localizePermissionLabel(name: string, t: Translator): string {
	const raw = name.trim();
	const exact = exactLabels.get(raw.toLowerCase());
	if (exact) return t(exact);
	for (const [pattern, key] of parameterizedLabels) {
		const match = pattern.exec(raw);
		const target = match?.[1]?.trim();
		if (target) return t(key, { target });
	}
	return name;
}

function labelUnits(label: string) {
	let units = 0;
	for (const char of label) {
		const code = char.codePointAt(0) ?? 0;
		units += code > 0xff ? 1.7 : 1;
	}
	return units;
}

// Switch from the compact horizontal footer to full-width rows before long
// provider labels wrap into uneven left/right clusters.
export function shouldStackPermissionChoices(labels: string[]) {
	if (labels.length === 0) return false;
	if (labels.length > 4) return true;
	let total = 0;
	for (const label of labels) {
		const width = labelUnits(label);
		if (width > 18) return true;
		total += width + 5;
	}
	return labels.length > 1 && total > 64;
}
