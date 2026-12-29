import { memo, useCallback, useMemo, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { HarnessConfigOption, HarnessId, SessionState, ThinkingLevel } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import type { MessageKey } from "../../../i18n/messages";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { Icon } from "../../../shared/ui";
import {
	isPermissionOption,
	isPickerOption,
	localizeHarnessOption,
	permissionTone,
	piThinkingOptions,
} from "../lib/harness-options";
import { HarnessOptionControl, SessionOptionsTrayPanel, type SessionOptionSection } from "./HarnessOptionControl";

function SlidersIcon({ size = 16 }: { size?: number }) {
	return (
		<Icon size={size}>
			<path d="M4 6h16M4 12h16M4 18h16" />
			<circle cx="9" cy="6" r="2" fill="var(--bg-elevated)" />
			<circle cx="15" cy="12" r="2" fill="var(--bg-elevated)" />
			<circle cx="10" cy="18" r="2" fill="var(--bg-elevated)" />
		</Icon>
	);
}

function ShieldIcon({ warning }: { warning: boolean }) {
	return (
		<Icon size={14}>
			<path d="M12 2.5c2.4 1.8 5.1 3 8 3.5v5c0 5.2-3.1 8.5-8 10.5C7.1 19.5 4 16.2 4 11V6c2.9-.5 5.6-1.7 8-3.5Z" />
			{warning ? <path d="M12 8v4.5M12 16h.01" strokeWidth={2.4} /> : null}
		</Icon>
	);
}

/** The shield owns permissions at every width. The narrow tray holds the remaining controls. */
export function buildSessionOptionSections({
	harness,
	session,
	thinkingLevels,
	configOptions,
	permissionsOnly = false,
	t,
}: {
	harness: HarnessId;
	session: SessionState | null;
	thinkingLevels: ThinkingLevel[];
	configOptions: HarnessConfigOption[];
	permissionsOnly?: boolean;
	t: (key: MessageKey) => string;
}): SessionOptionSection[] {
	const sections: SessionOptionSection[] = [];
	if (!permissionsOnly && harness === "pi" && session && thinkingLevels.length > 0) {
		const thinking = piThinkingOptions(session, thinkingLevels, t);
		if (thinking.choices.length) sections.push({ id: "thinking", name: t("composer.thinkingLevel"), ...thinking });
	}
	for (const source of configOptions) {
		if (!isPickerOption(harness, source)) continue;
		if (permissionsOnly !== isPermissionOption(harness, source.id)) continue;
		const localized = localizeHarnessOption(harness, source, t);
		if (!permissionsOnly && localized.options.length === 0) continue;
		const custom = harness === "opencode" && source.id === "sessionPermissions" && source.currentValue === "custom";
		sections.push({
			id: localized.id,
			name: localized.name,
			currentValue: custom ? t("permission.custom") : localized.currentValue || t("permission.unknown"),
			choices: localized.options.map((choice) => ({
				value: choice.value,
				name: choice.name,
				description: choice.description,
			})),
		});
	}
	return sections;
}

export const SessionOptionsTray = memo(function SessionOptionsTray({
	permissionsOnly = false,
}: {
	permissionsOnly?: boolean;
}) {
	const t = useT();
	const activeHarness = usePiStore((state) => state.activeHarness);
	const session = usePiStore((state) => (!permissionsOnly && state.activeHarness === "pi" ? state.session : null));
	const thinkingLevels = usePiStore((state) => state.thinkingLevels);
	const configOptions = usePiStore((state) => state.configOptions);
	const setThinkingLevel = usePiStore((state) => state.setThinkingLevel);
	const setConfigOption = usePiStore((state) => state.setConfigOption);
	const pushNotice = usePiStore((state) => state.pushNotice);

	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	const sections = useMemo(
		() =>
			buildSessionOptionSections({
				harness: activeHarness,
				session,
				thinkingLevels,
				configOptions,
				permissionsOnly,
				t,
			}),
		[activeHarness, session, thinkingLevels, configOptions, permissionsOnly, t],
	);

	if (sections.length === 0) return null;

	const label = t(permissionsOnly ? "composer.permissions" : "composer.sessionOptions");
	const tone = permissionsOnly ? permissionTone(activeHarness, configOptions) : undefined;
	const warning = tone === "warning" || tone === "alert" || tone === "danger";
	const summary = sections
		.map((section) => {
			const current = section.choices.find((choice) => choice.value === section.currentValue);
			return `${section.name}: ${current?.name ?? section.currentValue}`;
		})
		.join(" · ");

	const handleSelect = (sectionId: string, value: string) => {
		if (open && sections.length === 1) close();
		if (activeHarness === "pi" && sectionId === "thinking") {
			void setThinkingLevel(value as ThinkingLevel).catch((error) => pushNotice("error", errorMessage(error)));
			return;
		}
		if (sectionId === "sessionPermissions") setSaving(true);
		void setConfigOption(sectionId, value)
			.catch((error) => pushNotice("error", errorMessage(error)))
			.finally(() => setSaving(false));
	};

	return (
		<>
			{!permissionsOnly ? (
				<div className="composer-inline-options">
					{sections.map((section) => (
						<HarnessOptionControl key={section.id} section={section} onSelect={handleSelect} />
					))}
				</div>
			) : null}
			<div
				className="session-config-control session-options-tray"
				data-kind={permissionsOnly ? "permissions" : "tray"}
				ref={ref}
			>
				<button
					type="button"
					className={permissionsOnly ? "permissions-trigger" : "session-options-trigger"}
					data-tone={tone}
					disabled={saving}
					aria-busy={saving}
					data-open={open ? "true" : "false"}
					aria-haspopup="dialog"
					aria-expanded={open}
					aria-label={label}
					title={summary}
					onClick={() => setOpen((value) => !value)}
				>
					{permissionsOnly ? <ShieldIcon warning={warning} /> : <SlidersIcon />}
				</button>
				{open ? <SessionOptionsTrayPanel sections={sections} label={label} onSelect={handleSelect} /> : null}
			</div>
		</>
	);
});
