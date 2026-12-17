import { useEffect, useMemo } from "react";

import { useT } from "../../../i18n";
import { Icon } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { activeBlock } from "../lib/transcript";
import { useStickToBottom } from "../lib/use-stick-to-bottom";
import { PiSetupGuide } from "./PiSetupGuide";
import { SearchBar } from "./SearchBar";
import { StreamingItem, TranscriptList } from "./Transcript";
import { TranscriptScrollbar } from "./TranscriptScrollbar";

function JumpToBottomIcon() {
	return (
		<Icon size={15}>
			<path d="M12 3v13m-6-6 6 6 6-6M5 21h14" />
		</Icon>
	);
}

export function TranscriptView() {
	const t = useT();
	const items = usePiStore((state) => state.items);
	// Only StreamingItem needs the deltas. ResizeObserver follows the rendered
	// content, so the scroller need not measure layout for every incoming token.
	const streaming = usePiStore((state) => state.streaming !== null);
	const widgets = usePiStore((state) => state.widgets);
	const status = usePiStore((state) => state.status);
	// Keying the list on the session resets its reveal window per conversation;
	// a carried-over window would mount history the new session never showed.
	const sessionKey = usePiStore((state) => state.activeSessionKey);
	// A jump from the history outline: the list reveals the item, scrolls to it and
	// marks it for a moment.
	const focus = usePiStore((state) => state.transcriptFocus);
	const { ref, atBottom, scrollToBottom, scrollToElement, setScrollTop, beginScrollbarDrag } =
		useStickToBottom<HTMLDivElement>([items, streaming]);

	const widgetLines = useMemo(() => Object.values(widgets).flat(), [widgets]);
	// While an open is pending the previous conversation stays on screen until the
	// answer swaps it, so the placeholder only covers the one case with nothing to
	// hold: the view the user left had no messages yet.
	const opening = usePiStore((state) => state.opening);
	const dormant = usePiStore((state) => state.dormant);
	const runtimeMissing = usePiStore((state) => state.runtimeMissing);
	// Keep the first-run setup guide anchored at the top instead of letting
	// stick-to-bottom scroll past its heading on shorter windows.
	useEffect(() => {
		if (runtimeMissing && items.length === 0 && !streaming) setScrollTop(0);
	}, [runtimeMissing, items.length, streaming, setScrollTop]);
	// One block stays unfolded: the newest reasoning (in full) or the newest tool
	// call (its bounded preview). While a turn is live it owns that slot, so the
	// history is already folded when the turn ends.
	const settledActive = useMemo(() => activeBlock(items), [items]);
	const active = streaming ? undefined : settledActive;

	return (
		<>
			{/* Floats over the transcript's top edge, where a browser puts its own
			    find bar; it must sit outside the scroller so scrolling does not
			    move it, and the scroller's ref is how the highlight pass reaches
			    the text without any transcript component knowing about search. */}
			<SearchBar container={ref} />
			<div className="transcript" ref={ref}>
				<div className="transcript-inner">
					{items.length === 0 && !streaming ? (
						runtimeMissing ? (
							<PiSetupGuide />
						) : opening && !dormant ? (
							<div className="empty-state">
								<p>{t("transcript.opening")}</p>
							</div>
						) : (
							<div className="empty-state">
								<h2>
									{dormant
										? t("empty.standby")
										: status === "ready"
											? t("empty.ready")
											: status === "error"
												? t("empty.error")
												: t("empty.starting")}
								</h2>
								<p>{t("empty.body")}</p>
							</div>
						)
					) : (
						<TranscriptList
							key={sessionKey ?? "session"}
							items={items}
							active={active}
							containerRef={ref}
							focus={focus}
							scrollTo={scrollToElement}
						/>
					)}
					<StreamingItem following={atBottom} />
					{widgetLines.length > 0 ? (
						<div className="tool-chip">
							<div className="tool-chip-body">
								<pre className="tool-pre">{widgetLines.join("\n")}</pre>
							</div>
						</div>
					) : null}
				</div>
			</div>
			{/* Floats just above the composer: the user asked for the shortcut where
			    the eye already is while typing, without taking a row from the chat. */}
			{runtimeMissing && items.length === 0 ? null : atBottom ? null : (
				<button
					type="button"
					className="jump-to-bottom"
					onClick={scrollToBottom}
					title={t("transcript.jumpToBottom")}
					aria-label={t("transcript.jumpToBottom")}
				>
					<JumpToBottomIcon />
					{t("transcript.jumpToBottom")}
				</button>
			)}
			{/* Outside the scroller on purpose: its track runs past the composer down
			    to the status bar, which the transcript's own scrollbar cannot do. */}
			<TranscriptScrollbar target={ref} setScrollTop={setScrollTop} onDragStart={beginScrollbarDrag} />
		</>
	);
}
