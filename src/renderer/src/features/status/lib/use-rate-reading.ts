import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { currentRate, formatRateValue, settledRate } from "../../chat/model";

/** Subscribe only to displayed readings. Streaming deltas keep their own sampler. */
export function useRateReading() {
	const t = useT();
	const rate = usePiStore((state) => {
		const waiting = state.rateStartedAt !== undefined && state.ttft === undefined;
		if (waiting && !state.rateSample?.showPrevious) return undefined;
		return currentRate(state.liveRate, state.rateSample);
	});
	const measured = usePiStore((state) => state.rateDetails);
	// Reopened history can supply a native clock even without any live deltas.
	const saved = usePiStore((state) => {
		if (state.session?.isStreaming || state.runStartedAt !== undefined) return undefined;
		const stats = state.stats;
		if (stats?.sessionFile && stats.sessionFile !== state.activePath) return undefined;
		return stats?.lastResponse;
	});
	const details = rate === undefined ? saved : measured;
	return {
		text: formatRateValue(rate ?? (saved && settledRate(saved.tokens, 0, saved.durationMs))),
		title: details
			? t("status.rateMeasured", { tokens: details.tokens, seconds: (details.durationMs / 1000).toFixed(3) })
			: t("status.throughput"),
	};
}
