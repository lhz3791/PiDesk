import type { AgentEvent } from "@shared/protocol/types";
import type { StoreApi } from "../../app/store-api";
import { progressPatch } from "./model";
import { t } from "../../i18n";

/** These events can arrive before a prompt is acknowledged or outside any turn. */
export function handleSessionProgress({ get, set }: StoreApi, event: AgentEvent, now: number): boolean {
	if (event.type === "compaction_start" || event.type === "compaction_end" || event.type === "auto_retry_start") {
		const patch = progressPatch(get(), event, now);
		if (Object.keys(patch).length) set(patch);
		if (event.type === "compaction_start") return true;
	}
	if (event.type === "compaction_end") {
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
