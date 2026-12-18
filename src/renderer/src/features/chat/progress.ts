import type { AgentEvent } from "@shared/protocol/types";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { t } from "../../i18n";

/** These events can arrive before a prompt is acknowledged or outside any turn. */
export function handleSessionProgress({ get, set }: StoreApi, event: AgentEvent, now: number): boolean {
	if (event.type === "compaction_start") {
		set((prev) => {
			const patch: Partial<PiStore> = {};
			if (prev.session) patch.session = { ...prev.session, isCompacting: true };
			// Pause any active TTFT wait so summarizing history is not charged to the model.
			if (prev.ttft === undefined && prev.rateStartedAt !== undefined) patch.rateStartedAt = undefined;
			return Object.keys(patch).length > 0 ? patch : prev;
		});
		return true;
	}
	if (event.type === "compaction_end") {
		set((prev) => {
			const patch: Partial<PiStore> = {};
			if (prev.session) patch.session = { ...prev.session, isCompacting: false };
			const inRun =
				Boolean(prev.session?.isStreaming) || (prev.runStartedAt !== undefined && prev.runSettledAt === undefined);
			// A threshold compaction inside `prepareRequest` runs after `turn_start`;
			// resume the wait here so TTFT covers only the model call that follows.
			if (
				inRun &&
				event.reason === "threshold" &&
				!event.aborted &&
				!event.errorMessage &&
				prev.ttft === undefined &&
				prev.rateStartedAt === undefined
			) {
				patch.rateStartedAt = now;
			}
			return Object.keys(patch).length > 0 ? patch : prev;
		});
		// A manual compaction answers through `compact()`, which knows why pi
		// refused and can say it without pi's raw sentence. Reporting the same ending
		// from both places gave two toasts for one click; automatic compactions have
		// no caller to answer, so they keep reporting here.
		if (event.reason !== "manual") {
			if (event.aborted) get().pushNotice("warning", t("store.compactionAborted"));
			else if (event.errorMessage) get().pushNotice("error", t("store.compactionFailed"), event.errorMessage);
			else get().pushNotice("success", t("store.compacted"));
		}
		// A manual compaction has no following message_end to refresh the gauge.
		if (!event.aborted && !event.errorMessage) void get().refreshStats();
		if (event.reason !== "manual") void get().refreshState();
		return true;
	}
	if (event.type === "auto_retry_start") {
		// Backoff between retries is not model latency; the retry's own
		// `agent_start` / `turn_start` opens the next wait.
		set((prev) => (prev.ttft === undefined && prev.rateStartedAt !== undefined ? { rateStartedAt: undefined } : prev));
		get().pushNotice(
			"warning",
			t("store.retrying", { attempt: event.attempt, max: event.maxAttempts }),
			event.errorMessage,
		);
		return true;
	}
	if (event.type === "auto_retry_end") {
		if (!event.success) get().pushNotice("error", t("store.retryFailed"), event.finalError);
		return true;
	}
	if (event.type === "extension_error") {
		get().pushNotice("error", t("store.extensionError", { error: event.error }), event.extensionPath);
		return true;
	}
	return false;
}
