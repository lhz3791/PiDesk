import { useState, type ReactNode } from "react";

import type { ExtensionUiRequest } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { DialogBackdrop } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { PermissionDialog } from "./PermissionDialog";

/** Renders pi extension dialog requests (select / confirm / input / editor). */
export function ExtensionDialog() {
	const request = usePiStore((state) => state.pendingUi[0]);
	if (!request) return null;
	if (request.method === "permission") return <PermissionDialog key={request.id} request={request} />;
	// Keyed by request id: a queued request gets its own draft instead of
	// inheriting the previous dialog's text.
	return <ExtensionDialogBody key={request.id} request={request} />;
}

/** The frame every request draws into once; the four methods only fill the two slots. */
function DialogShell({
	title,
	body,
	footer,
	onCancel,
	wide,
}: {
	title: string;
	body: ReactNode;
	footer: ReactNode;
	onCancel: () => void;
	wide?: boolean;
}) {
	return (
		<DialogBackdrop onDismiss={onCancel}>
			<div className="dialog" style={wide ? { width: "min(720px, 92vw)" } : undefined}>
				<div className="dialog-header">{title}</div>
				<div className="dialog-body">{body}</div>
				<div className="dialog-footer">{footer}</div>
			</div>
		</DialogBackdrop>
	);
}

function ExtensionDialogBody({ request }: { request: ExtensionUiRequest }) {
	const t = useT();
	const respond = usePiStore((state) => state.respondUi);
	// Start with the extension's prefill but keep it as ordinary draft state: using
	// `draft || prefill` made an emptied editor fall back to the prefill, so the
	// user could never submit an empty value.
	const [draft, setDraft] = useState(request.prefill ?? "");

	const cancel = () => respond({ id: request.id, cancelled: true });
	const shell = (title: string, body: ReactNode, footer: ReactNode, wide = false) => (
		<DialogShell title={title} body={body} footer={footer} onCancel={cancel} wide={wide} />
	);
	const message = request.message ? <div>{request.message}</div> : null;

	switch (request.method) {
		case "select":
			return shell(
				request.title ?? t("dialog.selectTitle"),
				<>
					{message}
					<div className="dialog-options">
						{(request.options ?? []).map((option) => (
							<button key={option} className="dialog-option" onClick={() => respond({ id: request.id, value: option })}>
								{option}
							</button>
						))}
					</div>
				</>,
				<button className="text-button" onClick={cancel}>
					{t("dialog.cancel")}
				</button>,
			);
		case "confirm":
			return shell(
				request.title ?? t("dialog.confirmTitle"),
				message,
				<>
					<button className="text-button" onClick={() => respond({ id: request.id, confirmed: false })}>
						{t("dialog.no")}
					</button>
					<button className="primary" onClick={() => respond({ id: request.id, confirmed: true })}>
						{t("dialog.yes")}
					</button>
				</>,
			);
		case "input":
			return shell(
				request.title ?? t("dialog.inputTitle"),
				<>
					{message}
					<input
						autoFocus
						value={draft}
						placeholder={request.placeholder}
						onChange={(event) => setDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") respond({ id: request.id, value: draft });
							if (event.key === "Escape") cancel();
						}}
					/>
				</>,
				<>
					<button className="text-button" onClick={cancel}>
						{t("dialog.cancel")}
					</button>
					<button className="primary" onClick={() => respond({ id: request.id, value: draft })}>
						{t("dialog.submit")}
					</button>
				</>,
			);
		case "editor":
			return shell(
				request.title ?? t("dialog.editTitle"),
				<textarea
					autoFocus
					rows={14}
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Escape") cancel();
						if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
							respond({ id: request.id, value: draft });
						}
					}}
				/>,
				<>
					<button className="text-button" onClick={cancel}>
						{t("dialog.cancel")}
					</button>
					<button className="primary" onClick={() => respond({ id: request.id, value: draft })}>
						{t("dialog.save")}
					</button>
				</>,
				true,
			);
	}
}
