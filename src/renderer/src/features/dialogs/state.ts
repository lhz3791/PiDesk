import { applyDocumentTitle } from "../../app/document-title";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { t } from "../../i18n";
import { parseMcpReport } from "./lib/mcp-notice";

/**
 * Applies an extension's set-or-clear request: a non-empty value replaces its
 * key, an empty one removes it. `setStatus` and `setWidget` are the same
 * operation over two records.
 */
function setOrDelete<T extends string | string[]>(
	record: Record<string, T>,
	key: string,
	value: T | undefined,
): Record<string, T> {
	const next = { ...record };
	if (value === undefined || value.length === 0) delete next[key];
	else next[key] = value;
	return next;
}

/** Native-style prompts requested by pi extensions. */
export function createExtensionActions(api: StoreApi): Pick<PiStore, "respondUi" | "handleExtensionUi"> {
	const { get, set } = api;
	return {
		respondUi(response) {
			const request = get().pendingUi.find((entry) => entry.id === response.id);
			window.pi.respondExtensionUi({
				type: "extension_ui_response",
				...response,
				// Send the answer to the process that asked, even when the dialog came
				// from a session that is now in the background.
				...(request?.sessionKey ? { sessionKey: request.sessionKey } : {}),
			});
			set((state) => ({ pendingUi: state.pendingUi.filter((request) => request.id !== response.id) }));
		},

		handleExtensionUi(request) {
			const active = get().activeSessionKey;
			const background = Boolean(request.sessionKey && active && request.sessionKey !== active);

			switch (request.method) {
				case "notify": {
					// pi reports unreachable MCP servers on every session start. That is a
					// property of the environment, not an error to interrupt for: the report
					// becomes the grey rows of the MCP panel. Only a line that describes no
					// server in particular still deserves a notice of its own.
					const report = parseMcpReport(request.message ?? "");
					if (report) {
						set((state) => ({
							mcpProblems: {
								...state.mcpProblems,
								...Object.fromEntries(report.problems.map((problem) => [problem.server, problem.detail])),
							},
						}));
						if (report.notes.length > 0) {
							get().pushNotice("warning", t("mcp.configError"), report.notes.join("\n"));
						}
						return;
					}
					// Notifications are useful regardless of which session raised them.
					get().pushNotice(request.notifyType ?? "info", request.message ?? "");
					return;
				}
				case "setStatus": {
					if (background) return;
					const key = request.statusKey ?? "default";
					set((state) => ({ statusEntries: setOrDelete(state.statusEntries, key, request.statusText) }));
					return;
				}
				case "setWidget": {
					if (background) return;
					const key = request.widgetKey ?? "default";
					set((state) => ({ widgets: setOrDelete(state.widgets, key, request.widgetLines) }));
					return;
				}
				case "setTitle":
					if (background) return;
					if (request.title) applyDocumentTitle(request.title);
					return;
				case "set_editor_text":
					// Never overwrite the composer of the session on screen.
					if (background) return;
					if (request.text) window.dispatchEvent(new CustomEvent("pi:set-editor-text", { detail: request.text }));
					return;
				default:
					// Dialog methods block pi until answered. Showing them even for a
					// background session prevents that process from hanging forever.
					set((state) => ({ pendingUi: [...state.pendingUi, request] }));
					return;
			}
		},
	};
}
