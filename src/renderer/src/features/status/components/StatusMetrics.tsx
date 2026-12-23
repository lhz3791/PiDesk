import { memo } from "react";
import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { cacheHitRate, formatCacheRate } from "../lib/cache";
import { useRunClock } from "../lib/use-run-clock";
import { formatRateValue, formatSeconds, ZERO_RATE, ZERO_TTFT } from "../../chat/model";

/** Keep rate changes and clock ticks out of the model and thinking pickers. */
export const StatusMetrics = memo(function StatusMetrics() {
	const t = useT();
	const stats = usePiStore((state) => state.stats);
	const liveRate = usePiStore((state) => state.liveRate);
	const openCode = usePiStore((state) => state.activeHarness === "opencode");
	const details = usePiStore((state) => state.rateDetails);
	const ttft = usePiStore((state) => state.ttft);
	const rateStartedAt = usePiStore((state) => state.rateStartedAt);
	// A boolean, not the streaming state: subscribing to the object itself would
	// re-render the metrics on every delta. The wait is read from its own
	// baseline rather than from `streaming`: pi sends the assistant `message_start`
	// only after the provider answered, so the transcript is still empty while the
	// composer already has a wait to report.
	const waitingForFirstToken = usePiStore((state) => state.rateStartedAt !== undefined && state.ttft === undefined);
	const waiting = waitingForFirstToken && rateStartedAt !== undefined;
	const { waitElapsed } = useRunClock(undefined, undefined, waiting ? rateStartedAt : undefined);

	// Cumulative for the session, so it moves with every message pi saves; the
	// store re-reads the statistics during a run instead of only at its end. It
	// stays hidden until the provider reports an actual cache read.
	const cacheRate = cacheHitRate(stats?.tokens);
	const cachePercent = formatCacheRate(cacheRate);
	// While a run is active this is the rate of the message in flight; afterwards it
	// keeps showing the last measurement until the next run resets it. The wait for
	// the first token is shown beside the rate, not folded into it.
	const estimated = openCode && liveRate !== undefined && !details;
	const rate = (estimated ? "≈" : "") + (formatRateValue(liveRate) ?? ZERO_RATE);
	const rateTitle =
		openCode && details
			? t(details.native ? "status.rateNative" : "status.rateObserved", {
					calls: details.calls,
					tokens: details.tokens,
					seconds: (details.durationMs / 1000).toFixed(3),
				})
			: t(estimated ? "status.rateEstimate" : "status.throughput");
	const timingMs = waitElapsed ?? ttft;
	const metrics = [
		{
			key: "ttft",
			text: formatSeconds(timingMs) ?? ZERO_TTFT,
			title: waiting ? t("status.waitingFirstToken") : t("status.ttft"),
		},
		{ key: "rate", text: rate, title: rateTitle },
		// The hit rate is a bare share: the tooltip carries the explanation, and a
		// session without cache reads shows nothing rather than a misleading `0%`.
		{ key: "cache", text: cachePercent, title: t("status.cacheHitTitle") },
	].filter((metric) => metric.text !== undefined);

	return (
		<span className="status-metrics">
			{metrics.map((metric) => (
				<span key={metric.key} data-metric={metric.key} title={metric.title}>
					{metric.text}
				</span>
			))}
		</span>
	);
});
