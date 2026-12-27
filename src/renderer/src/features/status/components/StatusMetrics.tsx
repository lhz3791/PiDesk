import { memo } from "react";
import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { Icon } from "../../../shared/ui";
import { useRunClock } from "../lib/use-run-clock";
import { formatSeconds } from "../../chat/model";
import { useRateReading } from "../lib/use-rate-reading";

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
	const rate = useRateReading();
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

	// Only show metrics once a throughput reading exists, keeping desktop and
	// mobile consistent and avoiding a dangling latency-only badge while idle.
	if (rate.text === undefined) return null;

	const timingMs = waitElapsed ?? ttft;
	const metrics = [
		{
			key: "ttft",
			icon: stopwatch,
			text: formatSeconds(timingMs),
			title: waiting ? t("status.waitingFirstToken") : t("status.ttft"),
		},
		{ key: "rate", icon: speedometer, ...rate },
	].filter((metric) => metric.text !== undefined);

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
