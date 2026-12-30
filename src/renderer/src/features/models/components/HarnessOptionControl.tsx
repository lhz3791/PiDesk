import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { ChevronDownIcon, TAB_SETTLE_MS, TabTrack, prefersReducedMotion } from "../../../shared/ui";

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

type SelectOption = (sectionId: string, value: string) => void;

/** Desktop shows one trigger per section. The narrow tray groups the same sections together. */
export function HarnessOptionControl({ section, onSelect }: { section: SessionOptionSection; onSelect: SelectOption }) {
	const [open, setOpen] = useState(false);
	const [pendingValue, setPendingValue] = useState<string>();
	const ref = useRef<HTMLDivElement | null>(null);
	const trigger = useRef<HTMLButtonElement | null>(null);
	const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const clearCloseTimer = useCallback(() => {
		if (closeTimer.current !== null) {
			clearTimeout(closeTimer.current);
			closeTimer.current = null;
		}
	}, []);
	const close = useCallback(() => {
		clearCloseTimer();
		setPendingValue(undefined);
		setOpen(false);
		trigger.current?.focus({ preventScroll: true });
	}, [clearCloseTimer]);
	useDismissPopover(open, ref, close);
	useEffect(() => clearCloseTimer, [clearCloseTimer]);
	useEffect(() => {
		if (!open) return;
		const current =
			ref.current?.querySelector<HTMLInputElement>("input:checked") ??
			ref.current?.querySelector<HTMLInputElement>("input");
		current?.focus({ preventScroll: true });
		current?.scrollIntoView({ block: "nearest" });
	}, [open]);

	const activeValue = pendingValue ?? section.currentValue;
	const current = section.choices.find((choice) => choice.value === activeValue);
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const { key, target } = event;
		if (!open) {
			if (key === "ArrowDown" || key === "ArrowUp") {
				event.preventDefault();
				setOpen(true);
			}
			return;
		}
		if (!(target instanceof HTMLInputElement)) return;
		if (key === "Enter" || key === " ") {
			event.preventDefault();
			if (target.checked) close();
			else target.click();
			return;
		}
		// Move focus without applying an intermediate level or closing the popover.
		const delta = key === "ArrowDown" || key === "ArrowRight" ? 1 : key === "ArrowUp" || key === "ArrowLeft" ? -1 : 0;
		if (!delta) return;
		event.preventDefault();
		const inputs = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>("input"));
		inputs[(inputs.indexOf(target) + delta + inputs.length) % inputs.length]?.focus();
	};
	return (
		<div
			className="session-config-control"
			data-kind={section.id === "thinking" ? "thinking" : "option"}
			data-option-id={section.id}
			ref={ref}
			onKeyDown={onKeyDown}
		>
			<button
				type="button"
				ref={trigger}
				className="status-level"
				data-open={open}
				onClick={() => setOpen(!open)}
				aria-haspopup="dialog"
				aria-expanded={open}
				title={section.name}
			>
				<span>{current?.name ?? section.currentValue}</span>
				<ChevronDownIcon size={12} />
			</button>
			{open ? (
				<SessionOptionsTrayPanel
					sections={[{ ...section, currentValue: activeValue }]}
					label={section.name}
					onSelect={(id, value) => {
						onSelect(id, value);
						if (value === activeValue || prefersReducedMotion()) {
							close();
							return;
						}
						// Hold the single-section popover briefly so the active pill finishes gliding.
						setPendingValue(value);
						clearCloseTimer();
						closeTimer.current = setTimeout(close, TAB_SETTLE_MS);
					}}
				/>
			) : null}
		</div>
	);
}

export function SessionOptionsTrayPanel({
	sections,
	label,
	onSelect,
}: {
	sections: SessionOptionSection[];
	label: string;
	onSelect: SelectOption;
}) {
	const panelId = useId();
	return (
		<div className="session-config-popover" data-kind="tray" role="dialog" aria-label={label}>
			<div className="session-options-panel">
				{sections.map((section) => {
					const group = `${panelId}-${section.id}`;
					const selected = section.choices.some((choice) => choice.value === section.currentValue);
					return (
						<div key={section.id} className="session-options-section">
							<div className="session-options-head">
								<span className="session-options-label" id={group}>
									{section.name}
								</span>
								{!selected ? <span className="session-options-value">{section.currentValue}</span> : null}
							</div>
							{section.choices.length > 0 ? (
								<TabTrack
									className="session-options-choices"
									activeKey={section.currentValue}
									role="radiogroup"
									aria-labelledby={group}
									data-compact={section.choices.every((choice) => choice.name.length <= 2) || undefined}
								>
									{section.choices.map((choice) => (
										<label
											key={choice.value}
											className="session-options-choice"
											data-active={choice.value === section.currentValue || undefined}
											title={choice.description}
										>
											<input
												type="radio"
												name={group}
												value={choice.value}
												checked={choice.value === section.currentValue}
												onChange={() => onSelect(section.id, choice.value)}
											/>
											<span>{choice.name}</span>
										</label>
									))}
								</TabTrack>
							) : null}
						</div>
					);
				})}
			</div>
		</div>
	);
}
