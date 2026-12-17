import type { UsageKind } from "@shared/domain/usage";

import type { MessageKey } from "../../../i18n";

/**
 * Labels for the four billed token kinds.
 *
 * Kept in one map so the overview legend and a model's detail use the same words
 * for the same bucket.
 */
export const USAGE_KIND_LABELS: Record<UsageKind, MessageKey> = {
	input: "usage.kindInput",
	output: "usage.kindOutput",
	cacheRead: "usage.kindCacheRead",
	cacheWrite: "usage.kindCacheWrite",
};
