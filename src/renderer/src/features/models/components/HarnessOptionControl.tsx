import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { HarnessConfigOption } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { ChevronDownIcon } from "../../../shared/ui";
import { localizeHarnessOption } from "../lib/harness-options";

/** Renders one dynamic harness configuration option (mode, reasoning effort, etc.). */
export const HarnessOptionControl = memo(function HarnessOptionControl({
	option: source,
}: {
	option: HarnessConfigOption;
}) {
	const t = useT();
	const harness = usePiStore((state) => state.activeHarness);
	const option = useMemo(() => localizeHarnessOption(harness, source, t), [harness, source, t]);
	const setConfigOption = usePiStore((state) => state.setConfigOption);
	const pushNotice = usePiStore((state) => state.pushNotice);
	const [open, setOpen] = useState(false);
	const [activeIndex, setActiveIndex] = useState(0);
	const ref = useRef<HTMLDivElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);

	const close = useCallback(() => {
		setOpen(false);
		triggerRef.current?.focus({ preventScroll: true });
	}, []);
	useDismissPopover(open, ref, close);

	const currentChoice = option.options.find((entry) => entry.value === option.currentValue);
	const active = option.options.length ? Math.min(activeIndex, option.options.length - 1) : 0;

	useEffect(() => {
		if (!open) return;
		const item = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
		item?.focus({ preventScroll: true });
		item?.scrollIntoView({ block: "nearest" });
	}, [open, active]);

	const choose = (index: number) => {
		const next = option.options[index];
		if (!next) return;
		close();
		void setConfigOption(option.id, next.value).catch((error) => pushNotice("error", errorMessage(error)));
	};

	if (option.options.length === 0) return null;

	return (
		<div className="session-config-control" data-kind="option" data-option-id={option.id} ref={ref}>
			<button
				ref={triggerRef}
				type="button"
				className="status-level"
				data-open={open ? "true" : "false"}
				onClick={() => {
					if (open) {
						close();
						return;
					}
					const currentIndex = Math.max(
						0,
						option.options.findIndex((entry) => entry.value === option.currentValue),
					);
					setActiveIndex(currentIndex);
					setOpen(true);
				}}
				onKeyDown={(event) => {
					if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
						event.preventDefault();
						const currentIndex = Math.max(
							0,
							option.options.findIndex((entry) => entry.value === option.currentValue),
						);
						setActiveIndex(currentIndex);
						setOpen(true);
					}
				}}
				aria-haspopup="dialog"
				aria-expanded={open}
				title={option.name}
			>
				<span>{currentChoice?.name ?? option.currentValue}</span>
				<ChevronDownIcon size={11} />
			</button>
			{open ? (
				<div className="session-config-popover" data-kind="option" role="dialog" aria-label={option.name}>
					<div className="picker-panel">
						<div className="picker-list" ref={listRef} role="listbox">
							{option.options.map((choice, index) => (
								<button
									key={choice.value}
									type="button"
									className="picker-option"
									role="option"
									aria-selected={index === active}
									data-active={index === active}
									data-current={choice.value === option.currentValue}
									title={choice.description}
									onMouseEnter={() => setActiveIndex(index)}
									onClick={() => choose(index)}
									onKeyDown={(event) => {
										if (event.key === "Escape") {
											event.preventDefault();
											close();
										} else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
											event.preventDefault();
											const delta = event.key === "ArrowDown" ? 1 : -1;
											setActiveIndex((active + delta + option.options.length) % option.options.length);
										} else if (event.key === "Enter") {
											event.preventDefault();
											choose(active);
										}
									}}
								>
									<span className="picker-option-label">{choice.name}</span>
									{choice.value === option.currentValue ? (
										<span className="picker-option-meta">{t("picker.current")}</span>
									) : null}
								</button>
							))}
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
});
