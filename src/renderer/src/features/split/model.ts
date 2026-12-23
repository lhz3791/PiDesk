/**
 * Split view's pure model: one session pane's transcript state and the reducer
 * that keeps it current while the pane is not the active column.
 *
 * The active session folds its events into the store's flat fields (see
 * features/chat/events.ts). A pane cannot borrow those: every pane streams at the
 * same time, so each keeps its own copy here and the event handler writes into the
 * one whose session key or path matches.
 */
import type { AgentEvent, SessionState, TranscriptMessage } from "@shared/protocol/types";
import type { Locale } from "@shared/domain/settings";

import type { MessageKey } from "../../i18n/messages";
import {
	applyToolPatches,
	foldMessageTiming,
	interruptedItem,
	itemsFromMessages,
	nextId,
	reduceEvent,
	timingFields,
	toolsFromMessages,
	type MessageTiming,
	type StreamingState,
	type ToolRun,
	type TranscriptItem,
} from "../chat/model";

/** How many sessions the main column and its panes can show at once. */
const MAX_SPLIT_PANES = 4;

/**
 * Keeps the on-screen cell order stable across an open.
 *
 * A normal open replaces the old active path in its cell; focusing a pane leaves
 * the order untouched, and closing the active pane removes its path so the next
 * pane takes over the slot. The grid renders this list, not the active-first
 * order, which is what stops a click from moving panes around.
 */
export function splitOrderAfterOpen(
	order: readonly string[],
	previousActive: string | undefined,
	nextActive: string | undefined,
	mode: "replace" | "focus" | "close",
): string[] {
	if (!nextActive) return [...order];
	if (mode === "focus") return [...order];
	if (mode === "close") {
		const remaining = order.filter((path) => path !== previousActive);
		return remaining.includes(nextActive) ? remaining : [nextActive, ...remaining];
	}
	const index = previousActive ? order.indexOf(previousActive) : -1;
	if (index < 0) return order.includes(nextActive) ? [...order] : [nextActive, ...order];
	const replaced = order.map((path) => (path === previousActive ? nextActive : path));
	return replaced.filter((path, at) => replaced.indexOf(path) === at);
}

/** The drag payload a sidebar row hands to the transcript's drop target. */
export const SESSION_DRAG_TYPE = "application/x-pidesk-session";

/** The type a pane header puts on its own drag, which reorders the grid. */
export const PANE_DRAG_TYPE = "application/x-pidesk-split-pane";

/** The minimal DataTransfer surface needed to recognize a session drag. */
interface SessionDragPayload {
	types: readonly string[];
	getData(format: string): string;
}

export function hasSessionDrag(types: readonly string[]): boolean {
	return types.includes(SESSION_DRAG_TYPE);
}

/** One sidebar row's drag: the session and, when known, the project it belongs to. */
interface SessionDrag {
	path: string;
	cwd?: string;
}

/**
 * Encodes a row's drag.
 *
 * The path alone was enough while the rail showed one project at a time; with
 * every project's sessions on screen, a pane opened from another folder has to
 * know which project to boot in, so the project rides along with the path.
 */
export function sessionDragData(path: string, cwd?: string): string {
	return JSON.stringify(cwd ? { path, cwd } : { path });
}

/**
 * Reads the session from a sidebar drag.
 *
 * The custom type keeps a file drag (which the composer owns) from ever looking
 * like a session. A bare path is accepted too: the payload was a plain string
 * before the rail carried projects, and `text/plain` is the fallback for drags
 * started outside this window.
 */
export function readSessionDrag(transfer: SessionDragPayload): SessionDrag | undefined {
	if (!hasSessionDrag(transfer.types)) return undefined;
	const raw = transfer.getData(SESSION_DRAG_TYPE) || transfer.getData("text/plain");
	if (!raw) return undefined;
	try {
		const parsed = JSON.parse(raw) as { path?: unknown; cwd?: unknown };
		if (typeof parsed?.path === "string" && parsed.path) {
			return { path: parsed.path, ...(typeof parsed.cwd === "string" ? { cwd: parsed.cwd } : {}) };
		}
	} catch {
		// Not JSON: an older sender put the bare path there.
	}
	return raw.startsWith("{") ? undefined : { path: raw };
}

/** The extra panes beside the active session. */
export const MAX_SPLIT_EXTRAS = MAX_SPLIT_PANES - 1;

/**
 * The cell order the grid actually renders.
 *
 * The stored order can lag behind the active column — an open the order did not
 * see, a pane a status introduced — so it is completed here the same way for the
 * grid and for a drop that reorders it. Without one shared reading, dragging a
 * cell past the active column would compare against a list that does not name it.
 */
export function splitPaths(
	activePath: string | undefined,
	panePaths: readonly string[],
	order: readonly string[],
): string[] {
	const source = order.length > 0 ? order : [activePath, ...panePaths];
	const paths: string[] = [];
	for (const path of source) {
		if (path && !paths.includes(path)) paths.push(path);
	}
	// Entries are added defensively so a transient open can never hide a live pane.
	for (const path of panePaths) {
		if (!paths.includes(path)) paths.push(path);
	}
	if (activePath && !paths.includes(activePath)) paths.unshift(activePath);
	return paths;
}

/**
 * Moves one cell of the grid to another cell's place.
 *
 * The dragged pane takes the target's slot and the cells between shift by one:
 * dropping a cell on its neighbour swaps them, dropping it further away moves it
 * across the row. `after` is the pointer's half of the target, so a drop always
 * lands where the insertion line was drawn rather than at the target's start.
 */
export function moveSplitOrder(order: readonly string[], from: string, to: string, after = false): string[] {
	if (from === to || !order.includes(from) || !order.includes(to)) return [...order];
	const without = order.filter((path) => path !== from);
	const at = without.indexOf(to);
	if (at < 0) return [...order];
	without.splice(after ? at + 1 : at, 0, from);
	return without;
}

interface PaneView extends MessageTiming {
	session: SessionState | null;
	items: TranscriptItem[];
	tools: Record<string, ToolRun>;
	streaming: StreamingState | null;
	/**
	 * Output rate of the message this pane is streaming, in tokens per second.
	 *
	 * A pane has no status bar under it, so the speed it measures rides its own view
	 * and floats in the cell. The sampler fields cannot live in the store's
	 * flat fields: every pane streams at the same time, and the shared ones describe
	 * the active column only.
	 */
	rate?: number;
}

/**
 * The word a pane header puts beside its title.
 *
 * One reading for the main column and its panes, so the selected cell and the
 * background ones cannot disagree about "running" — the bug this replaced was the
 * active pane claiming nothing at all while a turn streamed in it.
 */
export function paneStatusLabel(
	status: SplitPane["status"],
	session: { isStreaming: boolean; isCompacting?: boolean } | null,
): MessageKey {
	switch (status) {
		case "ready":
			if (session?.isCompacting) return "status.compacting";
			return session?.isStreaming ? "status.working" : "status.idle";
		case "reconnecting":
			return "status.reconnecting";
		case "starting":
			return "status.starting";
		case "error":
			return "status.error";
		case "stopped":
			return "status.stopped";
		default:
			return "status.stopping";
	}
}

export interface SplitPane {
	/** The session file, which identifies the pane across process restarts. */
	path: string;
	/** The pi process behind the pane, once the open has answered. */
	sessionKey?: string;
	/**
	 * The folder the pane's process runs in. Panes are columns of their own, not
	 * "the other sessions of the open folder", so a pane may belong to another
	 * project and keeps streaming while the main column shows a different one.
	 */
	cwd: string;
	/** The workspace the pane belongs to, for the rail and the pane header. */
	workspaceKey: string;
	status: "starting" | "ready" | "reconnecting" | "error" | "stopped" | "stopping";
	message?: string;
	view: PaneView;
}

export function viewFromActive(state: Omit<PaneView, "rate"> & { liveRate?: number }): PaneView {
	return {
		session: state.session,
		items: state.items,
		tools: state.tools,
		streaming: state.streaming,
		rate: state.liveRate,
		...timingFields(state),
	};
}

export function emptyPaneView(session: SessionState | null = null): PaneView {
	return { ...timingFields(), session, items: [], tools: {}, streaming: null };
}

/** A pane's first paint, from the transcript stored beside the session. */
export function viewFromTranscript(
	messages: TranscriptMessage[],
	locale: Locale,
	session: SessionState | null = null,
): PaneView {
	return {
		session,
		...timingFields(),
		items: itemsFromMessages(messages, locale),
		tools: toolsFromMessages(messages),
		streaming: null,
	};
}

/**
 * Folds one pi event into the pane's own view.
 *
 * Mirrors the transcript half of the active handler: settled messages replace the
 * streamed partial, tool runs patch in place, and run/compaction flags ride the
 * session object the pane header reads. Side effects (notifications, session
 * listings, git refreshes) stay with the active handler; a pane is only a view.
 */
export function foldPaneEvent(view: PaneView, event: AgentEvent, now = Date.now()): PaneView {
	// Keep `view.session` untouched on high-frequency stream deltas; only clone it
	// on lifecycle events that mutate a session field.
	const next: PaneView = { ...view };
	if (event.type === "turn_start") {
		next.rateStartedAt = now;
		next.ttft = undefined;
	}

	if (event.type === "agent_start") {
		Object.assign(next, timingFields(), { rate: undefined, charsPerToken: view.charsPerToken });
		if (next.session) next.session = { ...next.session, isStreaming: true };
	} else if (event.type === "agent_settled") {
		if (view.ttft === undefined) next.rateStartedAt = undefined;
		const streaming = view.streaming;
		if (streaming && (streaming.text || streaming.thinking)) {
			next.items = [...next.items, interruptedItem(streaming, view.tools)];
		}
		next.streaming = null;
		if (next.session) next.session = { ...next.session, isStreaming: false };
	} else if (event.type === "session_info_changed" && event.name) {
		if (next.session) next.session = { ...next.session, sessionName: event.name };
	} else if (event.type === "thinking_level_changed") {
		if (next.session) next.session = { ...next.session, thinkingLevel: event.level };
	} else if (event.type === "compaction_start") {
		if (next.session) next.session = { ...next.session, isCompacting: true };
	} else if (event.type === "compaction_end") {
		if (next.session) next.session = { ...next.session, isCompacting: false };
	}

	// A message starting another turn after the previous one settled has no stale
	// partial to show; the reducer creates a fresh one from its first delta.
	const reduction = reduceEvent(event, next.streaming);
	if (reduction.streaming !== undefined) next.streaming = reduction.streaming;

	if (reduction.append?.length) {
		next.items = [...next.items, ...reduction.append];
	}

	if (reduction.userEcho) {
		const echo = reduction.userEcho;
		const matching = next.items.findIndex((item) => item.kind === "user" && item.streaming && item.text === echo.text);
		const index = matching !== -1 ? matching : next.items.findIndex((item) => item.kind === "user" && item.streaming);
		if (index === -1) {
			next.items = [
				...next.items,
				{
					id: nextId("user"),
					kind: "user",
					...(echo.entryId ? { entryId: echo.entryId } : {}),
					text: echo.text,
					images: echo.images,
					displayKey: echo.displayKey,
					timestamp: echo.timestamp,
				},
			];
		} else {
			const items = [...next.items];
			const current = items[index]!;
			items[index] = {
				...current,
				...(echo.entryId ? { entryId: echo.entryId } : {}),
				text: echo.text,
				displayKey: echo.displayKey,
				images: echo.displayKey || echo.images?.length ? echo.images : current.images,
				streaming: false,
				timestamp: echo.timestamp,
			};
			next.items = items;
		}
	}

	if (reduction.toolPatches?.length) {
		next.tools = applyToolPatches(next.tools, reduction.toolPatches);
	}

	return Object.assign(next, foldMessageTiming(event, view, next.streaming, now, view.rate));
}
