import type { ModelUsage } from "@shared/domain/usage";

import { UsageKindTable } from "./UsageKindTable";
import { UsageMeta } from "./UsageMeta";

/**
 * One model's own bill behind its row in the list: the same kind table the
 * overview uses, without the bars — the session's bars above stay in view as
 * the reference this split is compared against.
 */
export function UsageModelDetail({ row }: { row: ModelUsage }) {
	return (
		<div className="usage-detail">
			<UsageKindTable totals={row} />
			<UsageMeta totals={row} replies />
		</div>
	);
}
