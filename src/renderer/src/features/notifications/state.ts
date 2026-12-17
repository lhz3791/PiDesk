import type { CompactOutcome } from "@shared/domain/compaction";

import type { StoreApi } from "../../app/store-api";
import type { Notice, NoticeLevel, PiStore } from "../../app/store-types";
import { t } from "../../i18n";
import { nextId } from "../chat/model";

export function createNoticeActions({ set }: StoreApi): Pick<PiStore, "pushNotice" | "dismissNotice"> {
	return {
		pushNotice(level, message, detail) {
			const notice: Notice = { id: nextId("notice"), level, message, detail, timestamp: Date.now() };
			// Collapse identical active notices so repeated clicks against a broken state never stack duplicates.
			set((state) => {
				const rest = state.notices.filter(
					(existing) => !(existing.level === level && existing.message === message && existing.detail === detail),
				);
				return { notices: [...rest, notice].slice(-6) };
			});
		},

		dismissNotice(id) {
			set((state) => ({ notices: state.notices.filter((notice) => notice.id !== id) }));
		},
	};
}

/**
 * Reports how a manual compaction ended, at most once.
 *
 * pi refuses with sentences like "Nothing to compact (session too small)": that is
 * not a failure the user caused, and it cannot be printed as-is in a translated
 * toast. The main process classifies it into a problem code, and only a real
 * failure keeps pi's text, as the detail line where a diagnosis is useful.
 */
export function reportCompaction(
	outcome: CompactOutcome,
	pushNotice: (level: NoticeLevel, message: string, detail?: string) => void,
): void {
	if (outcome.ok) {
		pushNotice("success", t("store.compacted"));
		return;
	}
	switch (outcome.problem) {
		case "too-small":
			pushNotice("info", t("store.nothingToCompact"));
			return;
		case "already-compacted":
			pushNotice("info", t("store.alreadyCompacted"));
			return;
		case "cancelled":
			pushNotice("warning", t("store.compactionAborted"));
			return;
		case "failed":
			pushNotice("error", t("store.compactionFailed"), outcome.detail);
			return;
	}
}
