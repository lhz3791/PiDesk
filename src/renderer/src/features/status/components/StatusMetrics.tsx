import { memo } from "react";
import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { Icon } from "../../../shared/ui";
import { useRunClock } from "../lib/use-run-clock";
import { currentRate, formatRateValue, formatSeconds } from "../../chat/model";

const stopwatch = (
	<Icon size={14}>
		<circle cx="12" cy="14" r="8" />
		<path d="M10 2h4M12 2v4m6 2 1.8-1.8M12 14l3-4" />
	</Icon>
);
const speedometer = (
	<Icon size={14}>
		<path d="M3 18a10 10 0 1 1 18 0M12 14l5-6M6 13h1m5-6v1m5 5h1" />
		<circle cx="12" cy="14" r="1" />
	</Icon>
);

/** Keep rate changes and clock ticks out of the model and thinking pickers. */
export const StatusMetrics = memo(function StatusMetrics() {
	const t = useT();
	const liveRate = usePiStore((state) => currentRate(state.liveRate, state.rateSample));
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

	// A new model call can start before the previous rate is cleared.
	const rate = waiting ? undefined : formatRateValue(liveRate);
	const rateTitle = details
		? t("status.rateMeasured", {
				tokens: details.tokens,
				seconds: (details.durationMs / 1000).toFixed(3),
			})
		: t("status.throughput");
	const timingMs = waitElapsed ?? ttft;
	const metrics = [
		{
			key: "ttft",
			icon: stopwatch,
			text: formatSeconds(timingMs),
			title: waiting ? t("status.waitingFirstToken") : t("status.ttft"),
		},
		{ key: "rate", icon: speedometer, text: rate, title: rateTitle },
	].filter((metric) => metric.text !== undefined);

	if (!metrics.length) return null;
	return (
		<span className="status-metrics">
			{metrics.map((metric) => (
				<span key={metric.key} data-metric={metric.key} title={metric.title}>
					{metric.icon}
					{metric.text}
				</span>
			))}
		</span>
	);
});
