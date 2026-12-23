import type { AgentEvent } from "@shared/protocol/types";

import type { PiStore } from "../../app/store-types";
import { foldMessageTiming, type StreamingState } from "./model";

/** Publish the active column's measurement to its status bar and sidebar row. */
export function foldTimingEvent(
	event: AgentEvent,
	state: PiStore,
	nextStreaming: StreamingState | null,
	now: number,
): Partial<PiStore> {
	const { rate, ...timing } = foldMessageTiming(event, state, nextStreaming, now, state.liveRate);
	if (rate === undefined) return timing;
	const path = event.sessionPath ?? state.session?.sessionFile;
	return {
		...timing,
		liveRate: rate,
		...(path ? { sessionRates: { ...state.sessionRates, [path]: rate } } : {}),
	};
}
