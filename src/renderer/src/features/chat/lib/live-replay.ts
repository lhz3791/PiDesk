import type { Locale } from "@shared/domain/settings";
import type { AgentEvent, PiStatusPayload } from "@shared/protocol/types";

import { activePaneFields, emptyPaneView, foldPaneEvent, mergePaneHistory } from "../../split/model";
import { itemsFromMessages, toolsFromMessages, transcriptPatch } from "./transcript";

/** A cold open has no local snapshot to replay background events against. */
export function openTranscript(
	open: PiStatusPayload,
	buffered: readonly { event: AgentEvent; at: number }[],
	locale: Locale,
) {
	const messages = open.transcript ?? [];
	const replay = open.liveReplay;
	if (!replay) {
		return {
			items: itemsFromMessages(messages, locale),
			tools: toolsFromMessages(messages),
			transcriptOffset: open.transcriptOffset ?? 0,
			transcriptTotal: open.transcriptTotal ?? messages.length,
			loadingEarlier: false,
		};
	}

	let view = replayView(open.state, replay, buffered);
	// A message may have settled between the snapshot and the history read.
	view = mergePaneHistory(view, messages, locale, open.transcriptOffset, open.transcriptTotal);
	return { ...activePaneFields(view), session: view.session };
}

export function replayView(
	state: PiStatusPayload["state"],
	replay: NonNullable<PiStatusPayload["liveReplay"]>,
	buffered: readonly { event: AgentEvent; at: number }[],
) {
	// Rebuild display state without counting old tokens as fresh throughput
	// or firing notifications for work that happened before this view joined.
	let view = emptyPaneView(state);
	for (const event of replay.events) Object.assign(view, transcriptPatch(view, event));
	for (const { event, at } of buffered) {
		if (event.eventSeq !== undefined && event.eventSeq > replay.through) view = foldPaneEvent(view, event, at);
	}
	return view;
}
