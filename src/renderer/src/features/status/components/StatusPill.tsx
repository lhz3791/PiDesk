import { useState } from "react";
import type { PiStatus } from "@shared/protocol/types";

import { useT, type MessageKey } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { formatRunClock, rateTone } from "../../chat";
import { useRunClock } from "../lib/use-run-clock";

function ActivityClock({ compacting }: { compacting: boolean }) {
	const startedAt = usePiStore((state) => (state.runSettledAt === undefined ? state.runStartedAt : undefined));
	// Standalone compactions have no agent_start. An in-run compaction keeps the same clock.
	const [visibleSince] = useState(Date.now);
	const { runElapsed } = useRunClock(startedAt ?? (compacting ? visibleSince : undefined));
	const clock = formatRunClock(runElapsed);
	return clock ? <span>{clock.padStart(5, "0")}</span> : null;
}

/** Fixed pill label per process state; "ready" has none — the session activity names it instead. */
const PROCESS_LABELS: Partial<Record<PiStatus, MessageKey>> = {
	error: "status.error",
	starting: "status.starting",
	reconnecting: "status.reconnecting",
	stopping: "status.stopping",
	stopped: "status.stopped",
};

export function StatusPill() {
	const t = useT();
	const status = usePiStore((state) => state.status);
	const runtimeMissing = usePiStore((state) => state.runtimeMissing);
	const checkingRuntime = usePiStore((state) => state.checkingRuntime);
	const retryRuntime = usePiStore((state) => state.retryRuntime);
	const dormant = usePiStore((state) => state.dormant);
	const isStreaming = usePiStore((state) => Boolean(state.session?.isStreaming));
	const isCompacting = usePiStore((state) => Boolean(state.session?.isCompacting));
	const key = usePiStore((state) => state.activeSessionKey);
	const statusEntries = usePiStore((state) => state.statusEntries);
	// Subscribe to the discrete colour band instead of the raw float so 1 Hz
	// throughput jitter within the same band skips re-rendering the pill.
	const rateBand = usePiStore(({ liveRate }) => rateTone(liveRate));

	if (runtimeMissing) {
		return (
			<button
				type="button"
				className="pill pill-action"
				data-tone="warning"
				disabled={checkingRuntime}
				title={t("setup.retryHint")}
				onClick={() => void retryRuntime()}
			>
				<span className="dot" data-pulse={checkingRuntime} />
				{t(checkingRuntime ? "setup.checking" : "status.missingPi")}
			</button>
		);
	}

	// Busy outranks ready, so a streaming run keeps the pill hot even while the
	// process state flaps through a transition.
	const busy = isStreaming || isCompacting;
	const tone = status === "error" ? "error" : busy ? "busy" : status === "ready" ? "live" : "idle";
	const processLabel = PROCESS_LABELS[status];
	const label = dormant
		? t("status.dormant")
		: processLabel
			? t(processLabel)
			: isCompacting
				? t("status.compacting")
				: isStreaming
					? t("status.working")
					: t("status.idle");

	const custom = Object.values(statusEntries).filter(Boolean);
	// While a run streams, the whole pill takes the same speed band as the
	// throughput reading, dot included, so the breathing light and its label never
	// disagree about the colour. Once the run ends the pill falls back to its
	// steady green, which is the "done" mark rather than another measurement; an
	// error keeps its own colour because the stream may still be bleeding out.
	const rate = tone === "busy" ? rateBand : undefined;

	return (
		<>
			<span className="pill" data-tone={tone} data-rate={rate}>
				<span className="dot" data-pulse={tone === "busy"} />
				{label}
				{busy && status === "ready" && !dormant ? <ActivityClock key={key} compacting={isCompacting} /> : null}
			</span>
			{custom.map((entry, index) => (
				<span className="pill" key={index}>
					{entry}
				</span>
			))}
		</>
	);
}
