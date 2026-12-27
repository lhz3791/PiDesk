import { memo, useCallback, useMemo, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { HarnessConfigOption, HarnessId, SessionState, ThinkingLevel } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import type { MessageKey } from "../../../i18n/messages";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { Icon } from "../../../shared/ui";
import { localizeHarnessOption } from "../lib/harness-options";

export interface SessionOptionChoice {
	value: string;
	name: string;
	description?: string;
}

export interface SessionOptionSection {
	id: string;
	name: string;
	currentValue: string;
	choices: SessionOptionChoice[];
}

function SlidersIcon({ size = 15 }: { size?: number }) {
	return (
		<Icon size={size}>
			<path d="M4 6h16M4 12h16M4 18h16" />
			<circle cx="9" cy="6" r="2" fill="var(--bg-elevated)" />
			<circle cx="15" cy="12" r="2" fill="var(--bg-elevated)" />
			<circle cx="10" cy="18" r="2" fill="var(--bg-elevated)" />
		</Icon>
	);
}

/** Collects every secondary (non-model) session option so narrow layouts keep full parity with desktop. */
export function buildSessionOptionSections({
	harness,
	session,
	thinkingLevels,
	configOptions,
	t,
}: {
	harness: HarnessId;
	session: SessionState | null;
	thinkingLevels: ThinkingLevel[];
	configOptions: HarnessConfigOption[];
	t: (key: MessageKey) => string;
}): SessionOptionSection[] {
	const sections: SessionOptionSection[] = [];
	if (harness === "pi" && session && thinkingLevels.length > 0) {
		sections.push({
			id: "thinking",
			name: t("composer.thinkingLevel"),
			currentValue: session.thinkingLevel,
			choices: thinkingLevels.map((level) => ({ value: level, name: level })),
		});
	}
	for (const source of configOptions) {
		if (source.category === "model" || (harness === "pi" && source.id === "thinking")) continue;
		const localized = localizeHarnessOption(harness, source, t);
		if (localized.options.length === 0) continue;
		sections.push({
			id: localized.id,
			name: localized.name,
			currentValue: localized.currentValue,
			choices: localized.options.map((choice) => ({
				value: choice.value,
				name: choice.name,
				description: choice.description,
			})),
		});
	}
	return sections;
}

export function SessionOptionsTrayPanel({
	sections,
	label,
	onSelect,
}: {
	sections: SessionOptionSection[];
	label: string;
	onSelect: (sectionId: string, value: string) => void;
}) {
	return (
		<div className="session-config-popover" data-kind="tray" role="dialog" aria-label={label}>
			<div className="session-options-panel">
				{sections.map((section) => {
					const current = section.choices.find((choice) => choice.value === section.currentValue);
					return (
						<div key={section.id} className="session-options-section">
							<div className="session-options-head">
								<span className="session-options-label">{section.name}</span>
								<span className="session-options-value">{current?.name ?? section.currentValue}</span>
							</div>
							<div className="session-options-choices" role="radiogroup" aria-label={section.name}>
								{section.choices.map((choice) => {
									const active = choice.value === section.currentValue;
									return (
										<button
											key={choice.value}
											type="button"
											className="session-options-pill"
											role="radio"
											aria-checked={active}
											data-current={active || undefined}
											title={choice.description}
											onClick={() => onSelect(section.id, choice.value)}
										>
											{choice.name}
										</button>
									);
								})}
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
}

/**
 * Compact popover organizer for secondary session options (thinking level, mode,
 * reasoning effort, approval policy, sandbox mode) on narrow and mobile screens.
 */
export const SessionOptionsTray = memo(function SessionOptionsTray() {
	const t = useT();
	const activeHarness = usePiStore((state) => state.activeHarness);
	const session = usePiStore((state) => state.session);
	const thinkingLevels = usePiStore((state) => state.thinkingLevels);
	const configOptions = usePiStore((state) => state.configOptions);
	const setThinkingLevel = usePiStore((state) => state.setThinkingLevel);
	const setConfigOption = usePiStore((state) => state.setConfigOption);
	const pushNotice = usePiStore((state) => state.pushNotice);

	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	const sections = useMemo(
		() => buildSessionOptionSections({ harness: activeHarness, session, thinkingLevels, configOptions, t }),
		[activeHarness, session, thinkingLevels, configOptions, t],
	);

	if (sections.length === 0) return null;

	const summary = sections
		.map((section) => {
			const current = section.choices.find((choice) => choice.value === section.currentValue);
			return `${section.name}: ${current?.name ?? section.currentValue}`;
		})
		.join(" · ");

	const handleSelect = (sectionId: string, value: string) => {
		if (sections.length === 1) close();
		if (activeHarness === "pi" && sectionId === "thinking") {
			void setThinkingLevel(value as ThinkingLevel).catch((error) => pushNotice("error", errorMessage(error)));
			return;
		}
		void setConfigOption(sectionId, value).catch((error) => pushNotice("error", errorMessage(error)));
	};

	return (
		<div className="session-config-control session-options-tray" data-kind="tray" ref={ref}>
			<button
				type="button"
				className="session-options-trigger"
				data-open={open ? "true" : "false"}
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label={t("composer.sessionOptions")}
				title={summary}
				onClick={() => setOpen((value) => !value)}
			>
				<SlidersIcon size={15} />
			</button>
			{open ? (
				<SessionOptionsTrayPanel sections={sections} label={t("composer.sessionOptions")} onSelect={handleSelect} />
			) : null}
		</div>
	);
});
