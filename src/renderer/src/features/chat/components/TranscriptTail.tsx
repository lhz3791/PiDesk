import { useMemo } from "react";

import type { TranscriptItem } from "../lib/transcript";
import { pendingUserStart } from "../lib/transcript-reducer";
import { TranscriptItemView } from "./Transcript";

/** An in-flight reply keeps its position above the user's new messages.
 * Keep the settled history memoized across streaming deltas in both panes. */
export function useTranscriptTail(items: TranscriptItem[], streaming: boolean) {
	return useMemo(() => {
		const start = streaming ? pendingUserStart(items) : items.length;
		if (start === items.length) return { history: items, tail: null };
		return {
			history: items.slice(0, start),
			tail: items.slice(start).map((item) => <TranscriptItemView key={item.id} item={item} />),
		};
	}, [items, streaming]);
}
