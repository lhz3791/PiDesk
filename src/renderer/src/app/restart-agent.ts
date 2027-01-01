import { errorMessage } from "@shared/domain/errors";
import { t } from "../i18n";
import type { StoreApi } from "./store-api";
import type { PiStore } from "./store-types";

export function canRestartAgent(state: PiStore): boolean {
	const { activeSessionKey, session, status, opening, dormant } = state;
	if (!activeSessionKey || state.runtimeMissing || state.sessionPreview) return false;
	if (dormant) return !opening?.path;
	if (opening || (status !== "ready" && status !== "error")) return false;
	// The optimistic prompt precedes pi's agent_start acknowledgement.
	const last = state.items.at(-1);
	return (
		!session?.isStreaming &&
		!session?.isCompacting &&
		!session?.pendingMessageCount &&
		!(last?.kind === "user" && last.streaming) &&
		!state.queue.steering.length &&
		!state.queue.followUp.length &&
		!state.autoContinue &&
		!state.pendingUi.some((dialog) => !dialog.sessionKey || dialog.sessionKey === activeSessionKey)
	);
}

export async function restartAgent({ get, set }: StoreApi): Promise<void> {
	const before = get();
	const { activeSessionKey, status, dormant, widgets, statusEntries, mcpProblems } = before;
	if (!activeSessionKey || !canRestartAgent(before)) return;
	// Keep the transcript and draft mounted. Only the extension UI belongs to the old child.
	const opening = {};
	set({ status: "starting", dormant: false, opening, widgets: {}, statusEntries: {}, mcpProblems: {} });
	const current = () => get().activeSessionKey === activeSessionKey && get().opening === opening;
	try {
		const answer = await window.pi.restartAgent(activeSessionKey);
		if (!current()) return;
		get().handleStatus(answer);
		if (answer.status !== "ready" || answer.state?.loginRequired) return;
		if (before.activePath === before.blankSessionPath && answer.state?.messageCount === 0) {
			set({ blankSessionPath: answer.state.sessionFile });
		}
		get().pushNotice("success", t("store.restarted"));
	} catch (error) {
		// A refusal before replacement leaves the original process available.
		if (!current()) return;
		set({ status, dormant, opening: before.opening, widgets, statusEntries, mcpProblems });
		get().pushNotice("error", t("store.restartFailed"), errorMessage(error));
	}
}
