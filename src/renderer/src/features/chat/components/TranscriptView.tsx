import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { harnessDisplayName } from "@shared/domain/harness";

import { useT } from "../../../i18n";
import { Icon } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { activeBlock } from "../lib/transcript";
import { useStickToBottom } from "../lib/use-stick-to-bottom";
import { PiSetupGuide } from "./PiSetupGuide";
import { SearchBar } from "./SearchBar";
import { StreamingItem, TranscriptList, TranscriptToolsContext } from "./Transcript";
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
	const openingPreview = usePiStore((state) => state.openingPreview);
	const activePath = usePiStore((state) => state.activePath);
	const transcriptOffset = usePiStore((state) => state.transcriptOffset);
	const loadingEarlier = usePiStore((state) => state.loadingEarlier);
	const loadEarlierMessages = usePiStore((state) => state.loadEarlierMessages);
	// Only StreamingItem needs the deltas. ResizeObserver follows the rendered
	// content, so the scroller need not measure layout for every incoming token.
	const streaming = usePiStore((state) => state.streaming !== null);
	const widgets = usePiStore((state) => state.widgets);
	const status = usePiStore((state) => state.status);
	// Keying the list on the session path keeps the reveal window stable across
	// `openingPreview` -> `commitOpen` without remounting cached items.
	const sessionKey = usePiStore((state) => state.activeSessionKey);
	// A jump from the history outline: the list reveals the item, scrolls to it and
	// marks it for a moment.
	const focus = usePiStore((state) => state.transcriptFocus);
	const displayItems = openingPreview ? openingPreview.items : items;
	const displayStreaming = openingPreview ? false : streaming;
	const displayOffset = openingPreview ? openingPreview.transcriptOffset : transcriptOffset;
	const listKey = openingPreview?.path ?? activePath ?? sessionKey ?? "session";

	const { ref, atBottom, scrollToBottom, scrollToElement, setScrollTop, beginScrollbarDrag } =
		useStickToBottom<HTMLDivElement>([displayItems, displayStreaming]);

	const topSentinelRef = useRef<HTMLDivElement | null>(null);
	const prependAnchorRef = useRef<{ offset: number; height: number } | null>(null);

	useLayoutEffect(() => {
		const el = ref.current;
		const anchor = prependAnchorRef.current;
		if (!el || !anchor) return;
		if (transcriptOffset < anchor.offset) {
			const delta = el.scrollHeight - anchor.height;
			if (delta > 0) el.scrollTop += delta;
			prependAnchorRef.current = null;
		} else if (!loadingEarlier) {
			prependAnchorRef.current = null;
		}
	}, [items.length, transcriptOffset, loadingEarlier, ref]);

	const handleLoadEarlier = () => {
		const el = ref.current;
		if (el && transcriptOffset > 0 && !loadingEarlier) {
			prependAnchorRef.current = { offset: transcriptOffset, height: el.scrollHeight };
		}
		void loadEarlierMessages();
	};

	useEffect(() => {
		const root = ref.current;
		const sentinel = topSentinelRef.current;
		if (!root || !sentinel || displayOffset <= 0 || openingPreview || typeof IntersectionObserver === "undefined") {
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					const el = ref.current;
					if (el && !prependAnchorRef.current) {
						prependAnchorRef.current = { offset: transcriptOffset, height: el.scrollHeight };
					}
					void loadEarlierMessages();
				}
			},
			{ root, rootMargin: "300px 0px 0px 0px" },
		);
		observer.observe(sentinel);
		return () => observer.disconnect();
	}, [ref, displayOffset, openingPreview, transcriptOffset, loadEarlierMessages]);

	const widgetLines = useMemo(() => Object.values(widgets).flat(), [widgets]);
	// While an open is pending the previous conversation stays on screen until the
	// answer swaps it, so the placeholder only covers the one case with nothing to
	// hold: the view the user left had no messages yet.
	const opening = usePiStore((state) => state.opening);
	const dormant = usePiStore((state) => state.dormant);
	const runtimeMissing = usePiStore((state) => state.runtimeMissing);
	const activeHarness = usePiStore((state) => state.activeHarness);
	const harnesses = usePiStore((state) => state.harnesses);
	const harnessName = harnessDisplayName(activeHarness, harnesses);
	// Keep the first-run setup guide anchored at the top instead of letting
	// stick-to-bottom scroll past its heading on shorter windows.
	useEffect(() => {
		if (runtimeMissing && displayItems.length === 0 && !displayStreaming) setScrollTop(0);
	}, [runtimeMissing, displayItems.length, displayStreaming, setScrollTop]);
	// One block stays unfolded: the newest reasoning (in full) or the newest tool
	// call (its bounded preview). While a turn is live it owns that slot, so the
	// history is already folded when the turn ends.
	const settledActive = useMemo(() => activeBlock(displayItems), [displayItems]);
	const active = displayStreaming ? undefined : settledActive;

	const listElement = (
		<TranscriptList
			key={listKey}
			items={displayItems}
			active={active}
			containerRef={ref}
			focus={focus}
			scrollTo={scrollToElement}
		/>
	);

	return (
		<>
			{/* Floats over the transcript's top edge, where a browser puts its own
			    find bar; it must sit outside the scroller so scrolling does not
			    move it, and the scroller's ref is how the highlight pass reaches
			    the text without any transcript component knowing about search. */}
			<SearchBar container={ref} />
			<div className="transcript" ref={ref}>
				<div className="transcript-inner">
					{displayOffset > 0 && !openingPreview ? (
						<div className="transcript-load-earlier" ref={topSentinelRef}>
							<button
								type="button"
								className="transcript-load-earlier-btn"
								onClick={handleLoadEarlier}
								disabled={loadingEarlier}
							>
								{loadingEarlier
									? t("transcript.loadingEarlier")
									: t("transcript.loadEarlier", { count: displayOffset })}
							</button>
						</div>
					) : null}
					{displayItems.length === 0 && !displayStreaming ? (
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
												? t("empty.error", { name: harnessName })
												: t("empty.starting", { name: harnessName })}
								</h2>
								<p>{t("empty.body", { name: harnessName })}</p>
							</div>
						)
					) : openingPreview ? (
						<TranscriptToolsContext.Provider value={openingPreview.tools}>
							{listElement}
						</TranscriptToolsContext.Provider>
					) : (
						listElement
					)}
					{openingPreview ? null : <StreamingItem following={atBottom} />}
					{!openingPreview && widgetLines.length > 0 ? (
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
			{runtimeMissing && displayItems.length === 0 ? null : atBottom ? null : (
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
