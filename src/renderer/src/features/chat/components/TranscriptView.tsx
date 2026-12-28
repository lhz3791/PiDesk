import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useState } from "react";

import { useT } from "../../../i18n";
import { Icon } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { readOnlySession, visibleHarnessName } from "../../../app/session-harness";
import { activeBlock, type TranscriptItem } from "../lib/transcript";
import { useStickToBottom } from "../lib/use-stick-to-bottom";
import { PiSetupGuide } from "./PiSetupGuide";
import { SearchBar } from "./SearchBar";
import { TranscriptCwdContext, TranscriptList, TranscriptReadOnlyContext, TranscriptToolsContext } from "./Transcript";
import { useTranscriptTail } from "./TranscriptTail";
import { ToolDisclosures } from "./ToolDisclosures";
import { EarlierMessages } from "./EarlierMessages";
import { TranscriptScrollbar } from "./TranscriptScrollbar";

function JumpToBottomIcon() {
	return (
		<Icon size={15}>
			<path d="M12 3v13m-6-6 6 6 6-6M5 21h14" />
		</Icon>
	);
}

const NO_ITEMS: TranscriptItem[] = [];

export const TranscriptView = memo(function TranscriptView() {
	const target = usePiStore((state) => state.opening?.path ?? readOnlySession(state)?.summary.path ?? state.activePath);
	const pending = usePiStore((state) => !!state.opening?.path && state.opening.path !== state.activePath);
	// One scroller per target. Activation keeps the same animation and scroll observers.
	return <TranscriptSurface key={target} pending={pending} />;
});

function TranscriptSurface({ pending }: { pending: boolean }) {
	const t = useT();
	const opening = usePiStore((state) => state.opening);
	const [entering] = useState(!!opening?.path);
	const locked = usePiStore(readOnlySession);
	const items = usePiStore((state) => (pending || locked ? NO_ITEMS : state.items));
	const openingPreview = usePiStore((state) => (pending ? state.openingPreview : null));
	const transcriptOffset = usePiStore((state) => state.transcriptOffset);
	const loadingEarlier = usePiStore((state) => state.loadingEarlier);
	// Only StreamingItem needs the deltas. ResizeObserver follows the rendered
	// content, so the scroller need not measure layout for every incoming token.
	const streaming = usePiStore((state) => !pending && !locked && state.streaming !== null);
	const widgets = usePiStore((state) => (locked ? undefined : state.widgets));
	const status = usePiStore((state) => state.status);
	const focus = usePiStore((state) => (pending ? undefined : locked ? locked.focus : state.transcriptFocus));
	// Mount the first page at lower priority. Subsequent live events stay synchronous.
	const ready = useDeferredValue(!pending || !!openingPreview, !entering);
	const waiting = !ready || (pending && !openingPreview) || !!locked?.loading;
	const displayItems = waiting ? NO_ITEMS : (locked?.items ?? openingPreview?.items ?? items);
	const displayStreaming = !waiting && streaming;
	const displayOffset = pending || locked || waiting ? 0 : transcriptOffset;

	const { ref, atBottom, scrollToBottom, scrollToElement, setScrollTop, beginScrollbarDrag } =
		useStickToBottom<HTMLDivElement>([displayItems, displayStreaming]);

	// Only a new local send resumes following. Its echo may arrive after another scroll up.
	useLayoutEffect(() => {
		if (focus && "bottom" in focus) scrollToBottom();
	}, [focus, scrollToBottom]);

	const widgetLines = useMemo(() => (widgets ? Object.values(widgets).flat() : []), [widgets]);
	const dormant = usePiStore((state) => state.dormant);
	const runtimeMissing = usePiStore((state) => !locked && state.runtimeMissing);
	const harnessName = usePiStore(visibleHarnessName);
	// Keep the first-run setup guide anchored at the top instead of letting
	// stick-to-bottom scroll past its heading on shorter windows.
	useEffect(() => {
		if (runtimeMissing && displayItems.length === 0 && !displayStreaming) setScrollTop(0);
	}, [runtimeMissing, displayItems.length, displayStreaming, setScrollTop]);
	// Only an explicitly opened tool group can preview its latest output.
	const settledActive = useMemo(() => activeBlock(displayItems), [displayItems]);
	const active = displayStreaming ? undefined : settledActive;

	const { history, tail } = useTranscriptTail(displayItems, displayStreaming);
	const live = useMemo(() => (displayStreaming ? { following: atBottom } : undefined), [displayStreaming, atBottom]);
	const listElement = (
		<TranscriptList
			items={history}
			live={live}
			active={active}
			containerRef={ref}
			focus={focus && "id" in focus ? focus : undefined}
			scrollTo={scrollToElement}
		/>
	);

	return (
		<>
			{/* Floats over the transcript's top edge, where a browser puts its own
			    find bar; it must sit outside the scroller so scrolling does not
			    move it, and the scroller's ref is how the highlight pass reaches
			    the text without any transcript component knowing about search. */}
			{pending ? null : <SearchBar container={ref} />}
			<div className="transcript" ref={ref} data-entering={entering || undefined} aria-busy={!!opening || waiting}>
				<div className="transcript-inner">
					<ToolDisclosures>
						<EarlierMessages container={ref} offset={displayOffset} loading={loadingEarlier} />
						{waiting ? (
							<div className="transcript-opening" role="status">
								{t("transcript.opening")}
							</div>
						) : displayItems.length === 0 && !displayStreaming ? (
							locked ? (
								<div className="empty-state">
									<p>{locked.error ?? t("preview.empty")}</p>
								</div>
							) : runtimeMissing ? (
								<PiSetupGuide />
							) : status === "stopped" && !opening ? (
								<div className="empty-state" role="status">
									<h2>{t("error.agentStopped")}</h2>
									<p>{t("error.agentStoppedHint")}</p>
								</div>
							) : !harnessName ? (
								<div className="empty-state" role="status">
									<h2>{t("status.starting")}</h2>
								</div>
							) : opening && !dormant && (opening.path || status !== "starting") ? (
								<div className="empty-state">
									<p>{t("transcript.opening")}</p>
								</div>
							) : (
								<div className="empty-state">
									<h2>
										{dormant
											? t("empty.standby", { name: harnessName })
											: status === "ready"
												? t("empty.ready")
												: status === "error"
													? t("empty.error", { name: harnessName })
													: t("empty.starting", { name: harnessName })}
									</h2>
									<p>{t("empty.body", { name: harnessName })}</p>
								</div>
							)
						) : (
							<TranscriptCwdContext.Provider value={locked?.summary.cwd}>
								<TranscriptReadOnlyContext.Provider value={!!opening || !!locked}>
									<TranscriptToolsContext.Provider value={locked?.tools ?? openingPreview?.tools ?? null}>
										{listElement}
									</TranscriptToolsContext.Provider>
								</TranscriptReadOnlyContext.Provider>
							</TranscriptCwdContext.Provider>
						)}
						{tail}
						{!pending && !waiting && widgetLines.length > 0 ? (
							<div className="tool-chip">
								<div className="tool-chip-body">
									<pre className="tool-pre">{widgetLines.join("\n")}</pre>
								</div>
							</div>
						) : null}
					</ToolDisclosures>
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
