import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Locale } from "@shared/domain/settings";

import { useT } from "../../../i18n";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { ForkIcon, PencilIcon } from "../../../shared/ui";
import { HistoryImages } from "./HistoryImages";
import { canContinue, continueParts, displayParts, type DisplayPart, type DisplayRow } from "../lib/activity";
import { Markdown, StreamingMarkdown } from "./Markdown";
import { groupToolRows } from "../lib/tool-groups";
import { ToolBlocks } from "./ToolBlocks";
import { activeStreamingBlock, promptPositions } from "../lib/transcript";
import type { ActiveBlock, StreamingState, ToolRun, TranscriptItem } from "../lib/transcript";
import { PAGE_SIZE, useHistoryWindow } from "../lib/use-history-window";
import { streamPreview } from "../lib/stream-preview";

export { TranscriptToolsContext } from "./ToolBlocks";
export { TranscriptCwdContext } from "./MarkdownImage";

/** How long the jumped-to item stays marked; the CSS animation runs the same span. */
export const FOCUS_FLASH_MS = 3600;

// Reuse the locale data across a whole window of messages instead of building
// an Intl formatter for every timestamp when opening a long session.
const clocks: Partial<Record<Locale, Intl.DateTimeFormat>> = {};
function formatTime(timestamp: number, locale: Locale): string {
	clocks[locale] ??= new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
		hour: "2-digit",
		minute: "2-digit",
	});
	return clocks[locale].format(timestamp);
}

function MessageFooter({ item }: { item: TranscriptItem }) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const isError = item.stopReason === "error";
	if (!item.timestamp && !isError) return null;

	return (
		<div className="message-footer">
			<span className="footer-meta">{formatTime(item.timestamp, locale)}</span>
			{isError ? (
				<span className="footer-meta" data-tone="error">
					{t("message.error")}
				</span>
			) : null}
		</div>
	);
}

/**
 * True in a split pane that is not the active column: its rows must not offer
 * actions (forking, for one) that would run against the session on the main
 * column instead of the one the pane shows.
 */
export const TranscriptReadOnlyContext = createContext(false);

/** Subscribe to the live row outside React: a delta should not reconcile the
 * entire row just to start a timer. A supplied split pane uses the same clock. */
function useStreamPreview(provided: StreamingState | null | undefined, following: boolean) {
	const [frame, setFrame] = useState(() => (provided === undefined ? usePiStore.getState().streaming : provided));
	const preview = useMemo(() => streamPreview(setFrame), []);
	useEffect(() => {
		const sync = () => preview.visibility(document.hidden);
		sync();
		document.addEventListener("visibilitychange", sync);
		return () => {
			document.removeEventListener("visibilitychange", sync);
			preview.cancel();
		};
	}, [preview]);
	useEffect(() => {
		const sync = () => {
			const pixels = window.innerWidth * window.innerHeight * window.devicePixelRatio ** 2;
			preview.cadence(
				!following ? "reading" : !document.hasFocus() ? "background" : pixels >= 3500000 ? "large" : "normal",
			);
		};
		sync();
		window.addEventListener("focus", sync);
		window.addEventListener("blur", sync);
		window.addEventListener("resize", sync);
		return () => {
			window.removeEventListener("focus", sync);
			window.removeEventListener("blur", sync);
			window.removeEventListener("resize", sync);
		};
	}, [preview, following]);
	useEffect(() => {
		if (provided !== undefined) {
			preview.update(provided);
			return;
		}
		preview.update(usePiStore.getState().streaming);
		return usePiStore.subscribe((next, old) => {
			if (next.streaming !== old.streaming) preview.update(next.streaming);
		});
	}, [preview, provided]);
	return frame;
}

function renderParts(parts: DisplayPart[], latestId?: string, tools?: Record<string, ToolRun>) {
	return parts.map((part) => {
		if (part.type === "activity") {
			return <ToolBlocks key={part.key} activity={part} calls={part.calls} tools={tools} latestId={latestId} />;
		}
		return part.streaming ? (
			<StreamingMarkdown key={part.key} text={part.value} />
		) : (
			<Markdown key={part.key} text={part.value} assistant />
		);
	});
}

interface StreamingProps {
	prefix?: DisplayRow;
	following?: boolean;
	streaming?: StreamingState | null;
	tools?: Record<string, ToolRun>;
}

function StreamingItem(props: StreamingProps = {}) {
	const storeId = usePiStore((state) => (props.streaming === undefined ? state.streaming?.itemId : undefined));
	const id = props.streaming?.itemId ?? storeId;
	// A switch or settle must discard the previous draft and its pending paint immediately.
	return id ? <StreamingRow key={id} {...props} /> : null;
}

function StreamingRow({ streaming: supplied, tools: providedTools, following = true, prefix }: StreamingProps) {
	const t = useT();
	const streaming = useStreamPreview(supplied, following);
	const pendingCalls = useMemo(() => Object.values(streaming?.toolCalls ?? {}), [streaming?.toolCalls]);
	const lastCallId = pendingCalls.findLast((call) => call.id)?.id;
	// Subscribe only to whether the newest call is still running, never the whole
	// `state.tools` map: stdout updates inside a tool chip must not re-render the
	// streaming markdown and thinking blocks beside it.
	const storeLastRunning = usePiStore((state) =>
		providedTools !== undefined || !lastCallId ? false : (state.tools[lastCallId]?.status ?? "running") === "running",
	);
	const lastCallRunning = providedTools
		? Boolean(lastCallId && (providedTools[lastCallId]?.status ?? "running") === "running")
		: storeLastRunning;
	// The live turn always holds the active block: it is newer than the history.
	const active = useMemo(
		() => (streaming ? activeStreamingBlock(streaming, (id) => id === lastCallId && lastCallRunning) : undefined),
		[streaming, lastCallId, lastCallRunning],
	);
	const before = useMemo(() => (prefix ? displayParts(prefix) : []), [prefix]);
	if (!streaming) return null;
	const thinkingIndex = active?.kind === "thinking" ? (streaming.order?.at(-1)?.index ?? 0) : undefined;
	const parts = continueParts(before, displayParts(streaming, thinkingIndex));
	return (
		<div className="message" data-kind="assistant" data-item-id={prefix?.id}>
			{renderParts(parts, active?.kind === "tool" ? active.id : undefined, providedTools)}
			{streaming.streamError ? (
				<div className="notice" data-level="error" style={{ position: "static" }}>
					<div className="notice-body">{streaming.streamError}</div>
				</div>
			) : null}
			{!parts.length && !streaming.streamError ? <div className="hint">{t("message.waiting")}</div> : null}
		</div>
	);
}

/**
 * The two things a user message offers: edit it, or branch from it.
 *
 * `fromEnd` is how many later prompts carry the same text; editing the second
 * "run the tests" must not remove the first, when live echoes
 * lack a native entry id.
 *
 * Subscribes to primitives only: it renders inside every memoized user row, and a
 * session-object subscription here would re-render the whole transcript per delta.
 */
function MessageActions({ text, fromEnd, entryId }: { text: string; fromEnd: number; entryId?: string }) {
	const t = useT();
	const forkFromMessage = usePiStore((state) => state.forkFromMessage);
	const revertMessage = usePiStore((state) => state.revertMessage);
	const canEdit = usePiStore((state) => state.status === "ready" && Boolean(state.activeCapabilities.revert));
	const canFork = usePiStore((state) => state.status === "ready" && state.activeCapabilities.fork);
	// Codex only supports whole turns. In-turn steering has no branch id.
	const needsEntry = usePiStore((state) => state.activeHarness === "codex");
	if (needsEntry && !entryId) return null;
	// Omit the buttons while pi is not ready instead of leaving disabled nodes
	// hidden at opacity: 0: disabled flex children still reserve 64px of empty
	// space between the sent clock and the bubble, and toggling `:disabled` on
	// an existing button inside a contained hover row can leave WebKitGTK stuck
	// at opacity: 0. Clicking edit or fork during an active run aborts it first.
	if (!canEdit && !canFork) return null;
	return (
		<>
			{canEdit ? (
				<button
					type="button"
					className="message-action"
					title={t("transcript.editFromHere")}
					aria-label={t("transcript.editFromHere")}
					onClick={() => void revertMessage(text, fromEnd, entryId)}
				>
					<PencilIcon size={13} />
				</button>
			) : null}
			{canFork ? (
				<button
					type="button"
					className="message-action"
					title={t("transcript.forkFromHere")}
					aria-label={t("transcript.forkFromHere")}
					onClick={() => void forkFromMessage(text, fromEnd, entryId)}
				>
					<ForkIcon />
				</button>
			) : null}
		</>
	);
}

/**
 * Memoized: pi streams deltas every frame, and without this every settled
 * message (including its parsed markdown and highlighted code) would be
 * re-rendered on each one.
 */
export const TranscriptItemView = memo(function TranscriptItemView({
	item,
	toolCallId,
	fromEnd,
}: {
	item: DisplayRow;
	/** The one tool call that keeps its preview, if that is the active window. */
	toolCallId?: string;
	/**
	 * How many later rows carry the same prompt text; absent when none does, which
	 * is the usual case and the one a recount cannot move.
	 */
	fromEnd?: number;
}) {
	const locale = useUiStore((state) => state.locale);
	const readOnly = useContext(TranscriptReadOnlyContext);
	if (item.kind === "user") {
		// The sent time sits in the hover row beside the bubble, not inside it: as a
		// last line in the bubble it added a row to every prompt, and it is metadata
		// the reader only looks for while pointing at the message.
		const sent = item.timestamp ? formatTime(item.timestamp, locale) : null;
		return (
			<div
				className="message"
				data-kind="user"
				data-pending={item.streaming ? "true" : undefined}
				data-item-id={item.id}
			>
				<div className="message-row">
					{sent ? (
						<time className="message-time" dateTime={new Date(item.timestamp).toISOString()}>
							{sent}
						</time>
					) : null}
					{!readOnly && !item.streaming && item.text?.trim() ? (
						<MessageActions text={item.text} fromEnd={fromEnd ?? 0} entryId={item.entryId} />
					) : null}
					<div className="message-body">
						{item.text}
						{item.displayKey || item.images?.length ? (
							<HistoryImages images={item.images} displayKey={item.displayKey} />
						) : null}
					</div>
				</div>
			</div>
		);
	}

	if (item.kind === "assistant") {
		return (
			<div className="message" data-kind="assistant" data-item-id={item.id}>
				{renderParts(displayParts(item), toolCallId)}
				{item.errorMessage ? (
					<div className="notice" data-level="error" style={{ position: "static" }}>
						<div className="notice-body">{item.errorMessage}</div>
					</div>
				) : null}
				<MessageFooter item={item} />
			</div>
		);
	}

	if (item.kind === "bash") {
		return (
			<div className="message" data-kind="bash" data-item-id={item.id}>
				<pre className="tool-pre">{item.text}</pre>
			</div>
		);
	}

	if (item.kind === "notice") {
		return (
			<div className="message-header" style={{ justifyContent: "center", opacity: 0.8 }} data-item-id={item.id}>
				<span>— {item.text} —</span>
			</div>
		);
	}

	return (
		<div className="message" data-kind="assistant" data-item-id={item.id}>
			{item.text ? <Markdown text={item.text} /> : null}
		</div>
	);
});

export { StreamingItem };

/**
 * The settled part of the transcript, memoized on the item list.
 *
 * Scroll and pane updates do not change the settled messages. Keep them out
 * of reconciliation until the history or its active block actually changes.
 */
export const TranscriptList = memo(function TranscriptList({
	items,
	active,
	live,
	containerRef,
	focus,
	scrollTo,
}: {
	items: TranscriptItem[];
	active?: ActiveBlock;
	live?: StreamingProps;
	/** The viewport for observing pages of settled messages. */
	containerRef: React.RefObject<HTMLElement | null>;
	/** An item a jump asked to reveal; the nonce re-arms the same target. */
	focus?: { id: string; nonce: number };
	/** Brings the jumped-to item into view; the scroller uses it to stop following. */
	scrollTo?: (element: HTMLElement) => void;
}) {
	const { rows, owner } = useMemo(() => groupToolRows(items), [items]);
	// A new Pi message may continue the last activity. Only that row
	// subscribes to streaming updates, never the rest of the page.
	const end = rows.at(-1);
	const prefix = live && canContinue(end) ? end : undefined;
	const targetId = focus && (owner.get(focus.id) ?? focus.id);
	const focusIndex = targetId ? rows.findIndex((item) => item.id === targetId) : -1;
	const pages = useHistoryWindow(containerRef, rows.length, focusIndex);
	// Only the rows losing or gaining disclosure should see a changed prop.
	const toolId = active?.kind === "tool" ? active.id : undefined;

	// The jump runs after the anchoring above, so a reveal it caused cannot push the
	// target off screen again. It is armed once per nonce and then leaves the DOM
	// alone: the flash is an animation on one element, not list state.
	const consumedJump = useRef(0);
	const flashing = useRef<{ timer: number; element: HTMLElement } | null>(null);
	const pendingJump = useRef(0);
	useLayoutEffect(() => {
		// A send can supersede a history jump while its layout retries are still pending.
		if (!focus && pendingJump.current) {
			cancelAnimationFrame(pendingJump.current);
			pendingJump.current = 0;
		}
		if (!focus || focusIndex < 0 || focus.nonce === consumedJump.current) return;
		consumedJump.current = focus.nonce;
		const selector = `[data-item-id="${targetId}"]`;
		// The previous mark comes off before the next one goes on: clearing only the
		// timer would leave every earlier target highlighted for the rest of the visit.
		if (flashing.current) {
			window.clearTimeout(flashing.current.timer);
			flashing.current.element.classList.remove("is-focused");
			flashing.current = null;
		}
		if (pendingJump.current) cancelAnimationFrame(pendingJump.current);

		// The item may still be off-DOM on this commit, and a reveal that lands after
		// the scroll leaves the target short of the middle of the screen. Retrying
		// over the next frames covers both without pinning the viewport to a state
		// the reader did not ask for: the last attempt wins and then it stops.
		let tries = 0;
		const place = () => {
			pendingJump.current = 0;
			// On a newly mounted preview, the parent's ref can attach after this effect.
			const element = containerRef.current?.querySelector<HTMLElement>(selector);
			if (!element) {
				if (tries < 8) {
					tries += 1;
					pendingJump.current = requestAnimationFrame(place);
				}
				return;
			}
			if (scrollTo) scrollTo(element);
			else element.scrollIntoView({ block: "center" });
			if (!flashing.current) {
				element.classList.add("is-focused");
				flashing.current = {
					element,
					timer: window.setTimeout(() => element.classList.remove("is-focused"), FOCUS_FLASH_MS),
				};
			}
			// One more pass once the freshly mounted items above are laid out.
			if (tries < 3) {
				tries += 1;
				pendingJump.current = requestAnimationFrame(place);
			}
		};
		place();
	}, [focus, focusIndex, targetId, containerRef, scrollTo]);

	useEffect(
		() => () => {
			if (pendingJump.current) cancelAnimationFrame(pendingJump.current);
			if (flashing.current) window.clearTimeout(flashing.current.timer);
		},
		[],
	);

	// How far each user row is from the newest prompt carrying its text. Counted
	// over the whole list, not the mounted window: a reveal that mounts older
	// history must not change what a row on screen points at.
	const positions = useMemo(() => promptPositions(items), [items]);

	return (
		<>
			{pages.map(({ index, start, height }) => (
				<div
					className="history-page"
					key={index}
					data-history-page={index}
					data-first={rows[start]?.kind}
					data-last={rows[Math.min(start + PAGE_SIZE, rows.length) - 1]?.kind}
					data-folded={height ? "true" : undefined}
					style={height ? { height } : undefined}
				>
					{height
						? null
						: rows
								.slice(start, start + PAGE_SIZE)
								.map((item) =>
									item === prefix ? (
										<StreamingItem key={item.id} {...live} prefix={prefix} />
									) : (
										<TranscriptItemView
											key={item.id}
											item={item}
											toolCallId={toolId && item.blocks?.some((call) => call.id === toolId) ? toolId : undefined}
											fromEnd={positions.get(item.id)}
										/>
									),
								)}
				</div>
			))}
			{live && !prefix ? <StreamingItem {...live} /> : null}
		</>
	);
});
