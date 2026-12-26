import { useEffect, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import { sessionUsageByModel, sessionUsageWithStats, type SessionUsage } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { useRateReading } from "../../status";
import { UsageReport } from "./UsageReport";

function UsageRate() {
	const { text, title } = useRateReading();
	return text ? (
		<span className="usage-headline-meta" title={title}>
			{text}
		</span>
	) : null;
}

export function UsagePanel() {
	const activePath = usePiStore((state) => state.activePath);
	const key = usePiStore((state) => state.activeSessionKey);
	return <SessionUsagePanel key={JSON.stringify([key, activePath])} activePath={activePath} />;
}

function SessionUsagePanel({ activePath }: { activePath?: string }) {
	const t = useT();
	const stats = usePiStore((state) => state.stats);
	const running = usePiStore((state) =>
		Boolean(state.session?.isStreaming || (state.runStartedAt !== undefined && state.runSettledAt === undefined)),
	);
	const settledAt = usePiStore((state) => state.runSettledAt);
	const [entries, setEntries] = useState<SessionUsage | null>(null);
	const [error, setError] = useState<string | null>(null);

	// Read the per-model breakdown on open and settlement. During a tool loop,
	// use the smaller session snapshots instead of re-reading the transcript.
	useEffect(() => {
		let alive = true;
		window.pi.sessionUsage(activePath).then(
			(rows) => {
				if (!alive) return;
				setEntries(sessionUsageByModel(rows));
				setError(null);
			},
			(cause) => {
				if (alive) setError(errorMessage(cause));
			},
		);
		return () => {
			alive = false;
		};
	}, [activePath, settledAt]);

	const usage = sessionUsageWithStats(entries, stats?.sessionFile && stats.sessionFile !== activePath ? null : stats);
	if (usage && (usage.rows.length || usage.totals.tokens > 0)) {
		return <UsageReport usage={usage} rate={<UsageRate />} />;
	}
	if (error) {
		return (
			<div className="usage-empty" data-tone="error">
				<div>{t("usage.failed")}</div>
				<div className="usage-error-detail">{error}</div>
			</div>
		);
	}
	return (
		<div className="usage-empty">
			{t(running ? "usage.waiting" : usage ? "usage.empty" : "usage.loading")}
			<UsageRate />
		</div>
	);
}
