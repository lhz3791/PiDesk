import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import type { ExtensionUiRequest, PermissionOption } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { CrossIcon, DialogBackdrop, Icon } from "../../../shared/ui";
import { localizePermissionLabel, permissionTitleKey, shouldStackPermissionChoices } from "../lib/permission-labels";

function keepFocus(event: KeyboardEvent<HTMLDivElement>) {
	if (event.key !== "Tab") return;
	const targets = event.currentTarget.querySelectorAll<HTMLElement>("button, [tabindex='0']");
	const first = targets[0];
	const last = targets[targets.length - 1];
	if (event.shiftKey && (event.target === first || event.target === event.currentTarget)) {
		event.preventDefault();
		last?.focus();
	} else if (!event.shiftKey && event.target === last) {
		event.preventDefault();
		first?.focus();
	}
}

interface ResolvedChoice {
	option: PermissionOption;
	label: string;
}

export function PermissionDialog({ request }: { request: ExtensionUiRequest }) {
	const t = useT();
	const respond = usePiStore((state) => state.respondUi);
	const cancel = () => respond({ id: request.id, cancelled: true });
	useEscapeToClose(cancel);
	const heading = useId();
	const dialog = useRef<HTMLDivElement>(null);
	const actionsRef = useRef<HTMLDivElement>(null);
	const requiredInlineWidthRef = useRef<{ key: string; width: number } | null>(null);
	const [overflowState, setOverflowState] = useState<{ key: string; stacked: boolean } | null>(null);
	useLayoutEffect(() => {
		// An Enter intended for the composer must never approve a new request.
		const previous = document.activeElement;
		dialog.current?.focus();
		return () => {
			if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
		};
	}, []);

	const titleKey = permissionTitleKey(request.title);
	const reason = titleKey ? undefined : request.title;
	const tool = request.toolName !== request.title ? request.toolName : undefined;
	const options = request.permissionOptions ?? [];
	const resolved: ResolvedChoice[] = options.map((option) => ({
		option,
		label: localizePermissionLabel(option.name, t),
	}));
	const labelsKey = resolved.map(({ option, label }) => `${option.optionId}:${label}`).join("\n");
	const staticStacked = shouldStackPermissionChoices(resolved.map(({ label }) => label));
	const overflowStacked = !staticStacked && overflowState?.key === labelsKey && overflowState.stacked;
	const stacked = staticStacked || overflowStacked;

	// Catch font-metric or narrow-viewport overflows that the heuristic cannot predict.
	useLayoutEffect(() => {
		if (staticStacked) return;
		const container = actionsRef.current;
		if (!container) return;

		const measure = () => {
			const style = getComputedStyle(container);
			const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
			const available = container.clientWidth - padding;
			if (available <= 0) return;

			if (
				requiredInlineWidthRef.current?.key !== labelsKey &&
				container.dataset.layout === "inline" &&
				style.flexDirection === "row"
			) {
				const groups = Array.from(container.querySelectorAll<HTMLElement>(".permission-group"));
				const groupGap = parseFloat(style.columnGap) || 8;
				let needed = Math.max(0, groups.length - 1) * groupGap;
				for (const group of groups) {
					const buttons = Array.from(group.querySelectorAll<HTMLElement>(".permission-choice"));
					const buttonGap = parseFloat(getComputedStyle(group).columnGap) || 6;
					needed += Math.max(0, buttons.length - 1) * buttonGap;
					for (const button of buttons) {
						needed += Math.max(button.getBoundingClientRect().width, button.scrollWidth);
					}
				}
				requiredInlineWidthRef.current = { key: labelsKey, width: Math.ceil(needed) + 2 };
			}

			const cached = requiredInlineWidthRef.current;
			if (cached?.key === labelsKey) {
				const next = cached.width > available;
				setOverflowState((prev) =>
					prev?.key === labelsKey && prev.stacked === next ? prev : { key: labelsKey, stacked: next },
				);
			}
		};

		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(container);
		return () => observer.disconnect();
	}, [staticStacked, labelsKey]);
	const deny = resolved.filter(({ option }) => option.kind.startsWith("reject"));
	const allow = resolved.filter(({ option }) => !option.kind.startsWith("reject"));
	const orderedDeny = [
		...deny.filter(({ option }) => option.kind !== "reject_always"),
		...deny.filter(({ option }) => option.kind === "reject_always"),
	];
	const primaryAllow = allow.filter(({ option }) => option.kind === "allow_once");
	const secondaryAllow = allow.filter(({ option }) => option.kind !== "allow_once");
	const orderedAllow = stacked ? [...primaryAllow, ...secondaryAllow] : [...secondaryAllow, ...primaryAllow];
	const renderChoice = ({ option, label }: ResolvedChoice) => (
		<button
			key={option.optionId}
			className="permission-choice"
			data-kind={option.kind}
			onClick={() => respond({ id: request.id, value: option.optionId })}
		>
			{label}
		</button>
	);
	const denyGroup = orderedDeny.length ? <div className="permission-group">{orderedDeny.map(renderChoice)}</div> : null;
	const allowGroup = orderedAllow.length ? (
		<div className="permission-group permission-allow">{orderedAllow.map(renderChoice)}</div>
	) : null;

	return (
		<DialogBackdrop onDismiss={cancel}>
			<div
				ref={dialog}
				role="dialog"
				aria-modal="true"
				aria-labelledby={heading}
				className="dialog permission-dialog"
				tabIndex={-1}
				onKeyDown={keepFocus}
			>
				<div className="permission-header">
					<Icon size={18}>
						<path d="M12 2 4 5v6c0 5 3.2 8.5 8 11 4.8-2.5 8-6 8-11V5Z" />
						<path d="M12 8v4m0 3h.01" />
					</Icon>
					<h2 id={heading}>{t(titleKey ?? "dialog.permissionTitle")}</h2>
					{tool ? (
						<span className="dialog-tool-name" title={tool}>
							{tool}
						</span>
					) : null}
					<button
						className="permission-close"
						aria-label={t("dialog.cancel")}
						title={t("dialog.cancel")}
						onClick={cancel}
					>
						<CrossIcon size={15} />
					</button>
				</div>
				<div className="permission-body">
					{reason ? <div>{reason}</div> : null}
					{request.message && request.message !== reason ? <div>{request.message}</div> : null}
					{request.toolPreview ? (
						<pre className="dialog-preview" tabIndex={0}>
							{request.toolPreview}
						</pre>
					) : null}
				</div>
				<div ref={actionsRef} className="permission-actions" data-layout={stacked ? "stacked" : "inline"}>
					{stacked ? (
						<>
							{allowGroup}
							{denyGroup}
						</>
					) : (
						<>
							{denyGroup}
							{allowGroup}
						</>
					)}
					{!options.length ? (
						<div className="permission-group permission-allow">
							<button className="permission-choice" onClick={cancel}>
								{t("dialog.cancel")}
							</button>
						</div>
					) : null}
				</div>
			</div>
		</DialogBackdrop>
	);
}
