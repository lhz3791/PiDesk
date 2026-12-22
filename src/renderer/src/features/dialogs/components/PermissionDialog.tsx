import { useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";

import type { ExtensionUiRequest, PermissionOption } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useT, type MessageKey } from "../../../i18n";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { CrossIcon, DialogBackdrop, Icon } from "../../../shared/ui";

// Only translate standard labels. A provider can use the same kind for
// different scopes, such as a single directory or an entire session.
const labels = new Map<string, MessageKey>([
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
]);

const titles = new Map<string, MessageKey>([
	["Permission required", "dialog.permissionTitle"],
	["Allow command execution", "permission.command"],
	["Allow file changes", "permission.files"],
	["Allow additional permissions", "permission.additional"],
	["Allow patch", "permission.patch"],
]);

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

export function PermissionDialog({ request }: { request: ExtensionUiRequest }) {
	const t = useT();
	const respond = usePiStore((state) => state.respondUi);
	const cancel = () => respond({ id: request.id, cancelled: true });
	useEscapeToClose(cancel);
	const heading = useId();
	const dialog = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		// An Enter intended for the composer must never approve a new request.
		const previous = document.activeElement;
		dialog.current?.focus();
		return () => {
			if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
		};
	}, []);

	const titleKey = titles.get(request.title ?? "");
	const reason = titleKey ? undefined : request.title;
	const tool = request.toolName !== request.title ? request.toolName : undefined;
	const options = request.permissionOptions ?? [];
	const deny = options.filter((option) => option.kind.startsWith("reject"));
	const allow = options.filter((option) => !option.kind.startsWith("reject"));
	const renderChoice = (option: PermissionOption) => {
		const key = labels.get(option.name.trim().toLowerCase());
		return (
			<button
				key={option.optionId}
				className="permission-choice"
				data-kind={option.kind}
				onClick={() => respond({ id: request.id, value: option.optionId })}
			>
				{key ? t(key) : option.name}
			</button>
		);
	};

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
				<div className="permission-actions">
					{deny.length ? <div className="permission-group">{deny.map(renderChoice)}</div> : null}
					{allow.length ? (
						<div className="permission-group permission-allow">
							{allow.filter((option) => option.kind !== "allow_once").map(renderChoice)}
							{allow.filter((option) => option.kind === "allow_once").map(renderChoice)}
						</div>
					) : null}
					{!options.length ? (
						<button className="permission-choice" onClick={cancel}>
							{t("dialog.cancel")}
						</button>
					) : null}
				</div>
			</div>
		</DialogBackdrop>
	);
}
