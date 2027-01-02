import type { AgentEvent, ImageContent, PiStatusPayload } from "@shared/protocol/types";

import {
	clearBackgroundSamplers,
	forgetBackgroundSampler,
	measureBackgroundRate as sampleBackgroundRate,
} from "./lib/background-rate";
import { clearQueueImages, forgetQueueSession } from "./lib/queue";
import {
	clearPathSnapshots,
	deletePathSnapshot,
	getPathSnapshot,
	savePathSnapshot,
	type CachedTranscript,
} from "./lib/path-cache";
import { activePaneFields, foldPaneEvent, viewFromActive, type SplitPane } from "../split/model";
import { snapshotCost } from "./lib/snapshot-cost";

export { deletePathSnapshot, forgetBackgroundSampler, getPathSnapshot, savePathSnapshot, type CachedTranscript };

import { useUiStore } from "../../app/settings-store";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { nextId } from "./model";
import { openTranscript, replayView } from "./lib/live-replay";

/** Bound by createChatActions; replay folds through the store's own handler. */
let bound: StoreApi;

export function bindBuffers(api: StoreApi): void {
	bound = api;
}

/** The fields resetTranscript clears are captured and restored together. */
const VIEW_KEYS = [
	"session",
	"transcriptRead",
	"transcriptOffset",
	"transcriptTotal",
	"items",
	"tools",
	"streaming",
	// The automatic continuation belongs to the session too: a wait scheduled before
	// the user moved away is restored with it, and its stop action stays reachable.
	"autoContinue",
	"liveRate",
	"rateDetails",
	"rateSample",
	"rateStartedAt",
	"firstTokenAt",
	"lastTokenAt",
	"ttft",
	// The run timer belongs to the session too: a session left mid-run keeps
	// counting from its own start when it is opened again.
	"runStartedAt",
	"runSettledAt",
	"charsPerToken",
	"queue",
	"queueImages",
	"stats",
	"widgets",
	"statusEntries",
] as const;

type ViewFields = Pick<PiStore, (typeof VIEW_KEYS)[number]>;

type SessionSnapshot = ViewFields & {
	sessionPath?: string;
	title?: string;
};

/** Copies the view fields out of a store state or a snapshot. */
function pickView(source: PiStore | SessionSnapshot): ViewFields {
	return Object.fromEntries(VIEW_KEYS.map((key) => [key, source[key]])) as ViewFields;
}

const sessionSnapshots = new Map<string, SessionSnapshot>();
const sessionBuffers = new Map<string, BufferedEvent[]>();
const overflowingSessions = new Set<string>();
const replayedThrough = new Map<string, number>();
/** A background session running for hours cannot grow the renderer without bound. */
const MAX_BACKGROUND_EVENTS = 20_000;
/**
 * Background views kept in memory at once. Beyond this the least recently used
 * snapshot is dropped, which degrades exactly like an overflowed buffer: the
 * next open of that session re-reads its transcript from pi.
 */
const MAX_SESSION_SNAPSHOTS = 8;
const SNAPSHOT_BUDGET = 8 * 1024 * 1024;

/** True while buffered background events are replayed into the restored view. */
let replayingBufferedEvents = false;

/** Cheap read for the event handler and the notification guard. */
export function isReplayingBufferedEvents(): boolean {
	return replayingBufferedEvents;
}

function captureView(state: PiStore): SessionSnapshot {
	return {
		sessionPath: state.activePath,
		...pickView(state),
		title: typeof document !== "undefined" ? document.title : undefined,
	};
}

function persistPathSnapshot(view: SessionSnapshot): void {
	if (!view.sessionPath || view.transcriptRead !== undefined || view.streaming || view.items.length === 0) return;
	if (view.items.at(-1)?.streaming) return;
	savePathSnapshot({
		path: view.sessionPath,
		items: view.items,
		tools: view.tools,
		transcriptOffset: view.transcriptOffset,
		transcriptTotal: view.transcriptTotal,
	});
}

export function captureSession(key: string | undefined): void {
	if (!key) return;
	// Re-inserting moves the key to the end, so eviction follows how recently a
	// session was on screen rather than when it was first captured.
	const snapshot = captureView(bound.get());
	sessionSnapshots.delete(key);
	sessionSnapshots.set(key, snapshot);
	persistPathSnapshot(snapshot);
	if (!sessionBuffers.has(key)) sessionBuffers.set(key, []);
	trimSnapshots(false);
}

export function trimSnapshots(hidden: boolean): void {
	// Only persisted, idle views can be re-read from pi. The limits are soft
	// while a live run, replay, queued prompt or split pane owns the view.
	const state = bound.get();
	let bytes = 0;
	for (const view of sessionSnapshots.values()) bytes += snapshotCost(view);
	for (const [oldest, view] of sessionSnapshots) {
		if (!hidden && sessionSnapshots.size <= MAX_SESSION_SNAPSHOTS && bytes <= SNAPSHOT_BUDGET) break;
		if (hidden && (oldest === state.activeSessionKey || view.sessionPath === state.activePath)) continue;
		const path = view.sessionPath;
		if (
			!path ||
			state.runningSessions[path] ||
			state.extraPanes.some((pane) => pane.path === path) ||
			view.streaming ||
			view.session?.isStreaming ||
			view.session?.isCompacting ||
			view.autoContinue ||
			view.queue.steering.length ||
			view.queue.followUp.length ||
			replayKey === oldest ||
			sessionBuffers.get(oldest)?.length
		)
			continue;
		bytes -= snapshotCost(view);
		sessionSnapshots.delete(oldest);
		sessionBuffers.delete(oldest);
	}
}

/**
 * A background session's event, with the moment its process delivered it.
 *
 * The arrival time has to travel with the event: the throughput of a run is
 * measured on token arrivals, and a replay that used the replay time would put a
 * whole background generation on one instant. That made the status bar show a
 * single enormous rate after switching back, as if the session had produced
 * everything in the last second.
 */
interface BufferedEvent {
	event: AgentEvent;
	at: number;
	/**
	 * True when the process delivered the event while a replay of this session
	 * was still folding, so the event queued behind the replay instead of being
	 * handled at arrival. Its arrival-time side effects (sidebar counts, run
	 * marks) have not run yet and must not be suppressed when its slice comes.
	 */
	live?: boolean;
}

/**
 * Replay of a background session's buffered events, folded in slices.
 *
 * Thousands of buffered events replayed in one synchronous loop froze the frame
 * for as long as the folding took — half a second for a session that streamed
 * in the background for a while. Slices keep the main thread responsive and the
 * restored view fills in progressively. A live event for the session being
 * replayed must not jump the queue (its deltas would fold ahead of older
 * ones), so it is appended to the same queue and processed with live
 * semantics when its slice comes up.
 */
let replayQueue: BufferedEvent[] = [];
let replayKey: string | undefined;
let replayTimer: ReturnType<typeof setTimeout> | undefined;
/** True while a slice is folding, so the queue's own entries never re-queue. */
let pumpingReplay = false;
/** Events per slice: ~15 ms of folding, so one slice fits in a frame. */
const REPLAY_CHUNK = 500;

function stopReplay(): void {
	replayQueue = [];
	replayKey = undefined;
	if (replayTimer !== undefined) {
		clearTimeout(replayTimer);
		replayTimer = undefined;
	}
}

/**
 * Ends the replay and puts its unfolded rest back into the session's buffer.
 *
 * The rest is older than anything buffered after the user moved on, so it goes
 * in front; the partly replayed view itself was captured as the snapshot by
 * the switching flow.
 */
function abortReplay(): void {
	const key = replayKey;
	const remaining = replayQueue;
	stopReplay();
	if (!key) return;
	sessionBuffers.set(key, [...remaining, ...(sessionBuffers.get(key) ?? [])]);
}

/**
 * A single RPC batch often contributes dozens of deltas at one timestamp.
 * Keep its first token separate for the rate sampler, but publish the rest
 * of a contiguous block in one store write. Never cross a slice, timestamp,
 * tool boundary or the transition from buffered to live events.
 */
function* replayGroups(batch: BufferedEvent[]): Generator<BufferedEvent> {
	for (let i = 0; i < batch.length; i++) {
		const first = batch[i]!;
		yield first;
		if (first.live || first.event.type !== "message_update") continue;
		const update = first.event.assistantMessageEvent;
		if (!("delta" in update)) continue;
		let delta = "";
		while (i + 1 < batch.length) {
			const next = batch[i + 1]!;
			if (next.live || next.at !== first.at || next.event.type !== "message_update") break;
			const part = next.event.assistantMessageEvent;
			if (part.type !== update.type || part.contentIndex !== update.contentIndex) break;
			delta += part.delta;
			i++;
		}
		if (delta) yield { at: first.at, event: { ...first.event, assistantMessageEvent: { ...update, delta } } };
	}
}

function pumpReplay(): void {
	replayTimer = undefined;
	if (replayKey === undefined) return;
	// The user moved on mid-replay: the partly replayed view is the snapshot
	// now, and the rest waits in the session's buffer for the next open.
	if (bound.get().activeSessionKey !== replayKey) {
		abortReplay();
		return;
	}
	const batch = replayQueue.splice(0, REPLAY_CHUNK);
	pumpingReplay = true;
	try {
		for (const buffered of replayGroups(batch)) {
			// Replaying through the normal handler keeps every reduction (streamed
			// text, tool patches, notices) identical to live rendering; settle
			// events included, so the notification helper ignores this pass.
			replayingBufferedEvents = !buffered.live;
			bound.get().handleEvent(buffered.event, buffered.at);
		}
	} finally {
		replayingBufferedEvents = false;
		pumpingReplay = false;
	}
	if (replayQueue.length > 0) replayTimer = setTimeout(pumpReplay, 0);
	else stopReplay();
}

/**
 * Adds a live event behind an in-progress replay of the same session.
 *
 * Returns true when the caller must stop: the event joined the queue, or it
 * overflowed the replay and the tail now re-reads from pi. False means no replay
 * is pending and the event is handled normally.
 */
export function queueLiveEvent(event: AgentEvent, at: number): boolean {
	if (pumpingReplay || event.sessionKey === undefined) return false;
	if (event.eventSeq !== undefined && event.eventSeq <= (replayedThrough.get(event.sessionKey) ?? 0)) return true;
	if (replayKey !== event.sessionKey || replayQueue.length === 0) return false;
	if (replayQueue.length >= MAX_BACKGROUND_EVENTS) {
		overflowingSessions.add(event.sessionKey);
		sessionBuffers.delete(event.sessionKey);
		stopReplay();
		return true;
	}
	replayQueue.push({ event, at, live: true });
	return true;
}

export function bufferSessionEvent(key: string, event: AgentEvent, at: number): void {
	if (overflowingSessions.has(key)) return;
	const events = sessionBuffers.get(key) ?? [];
	if (events.length >= MAX_BACKGROUND_EVENTS) {
		// Too much happened while away: drop the replay and re-read the transcript
		// from pi when the session is opened again.
		overflowingSessions.add(key);
		sessionBuffers.delete(key);
		return;
	}
	events.push({ event, at });
	sessionBuffers.set(key, events);
}

function takeBufferedEvents(key: string): BufferedEvent[] {
	const events = sessionBuffers.get(key) ?? [];
	sessionBuffers.delete(key);
	return events;
}

export /** The snapshot a notification reads for a session that is not on screen. */
function snapshotFor(key: string | undefined): SessionSnapshot | undefined {
	return key ? sessionSnapshots.get(key) : undefined;
}

/** Recover deltas that arrived before a warm session became a pane. */
export function restoredPane(key: string, open?: PiStatusPayload) {
	if (open?.liveReplay) {
		replayedThrough.set(key, open.liveReplay.through);
		overflowingSessions.delete(key);
		return replayView(open.state, open.liveReplay, takeBufferedEvents(key));
	}
	const snap = snapshotFor(key);
	if (!snap || snap.transcriptRead || overflowingSessions.has(key)) return;
	let view = viewFromActive({ ...snap, loadingEarlier: false });
	for (const { event, at } of replayGroups(sessionBuffers.get(key) ?? [])) view = foldPaneEvent(view, event, at);
	return view;
}

/** A pane consumes events directly. Returning via the sidebar must not replay an older snapshot. */
export function savePane({ sessionKey: key, view }: SplitPane) {
	const snapshot = snapshotFor(key);
	if (!key || !snapshot || !view.historyReady) return;
	const updated = { ...snapshot, ...activePaneFields(view), session: view.session, transcriptRead: undefined };
	sessionSnapshots.set(key, updated);
	sessionBuffers.delete(key);
	overflowingSessions.delete(key);
	persistPathSnapshot(updated);
}

export function forgetSessionPath(path: string): void {
	const keys = [...sessionSnapshots].filter(([, snapshot]) => snapshot.sessionPath === path).map(([key]) => key);
	for (const key of keys) forgetSessionKey(key);
	// Delete after retiring keys so `forgetSessionKey` does not re-persist the forgotten snapshot.
	deletePathSnapshot(path);
}

export function forgetSessionKey(key: string): void {
	replayedThrough.delete(key);
	if (replayKey === key) stopReplay();
	const snap = sessionSnapshots.get(key);
	if (snap?.sessionPath) {
		const stale = Boolean(sessionBuffers.get(key)?.length) || overflowingSessions.has(key) || Boolean(snap.streaming);
		if (stale) deletePathSnapshot(snap.sessionPath);
		else persistPathSnapshot(snap);
	}
	// The process is gone, so its queue can never deliver the attachments we kept.
	forgetQueueSession(key);
	sessionSnapshots.delete(key);
	sessionBuffers.delete(key);
	overflowingSessions.delete(key);
	forgetBackgroundSampler(key);
}

/** Drops every buffered view; used when the workspace bootstrap changes wholesale. */
export function forgetAllSessions(): void {
	stopReplay();
	replayedThrough.clear();
	const keys = new Set([...sessionSnapshots.keys(), ...sessionBuffers.keys()]);
	for (const key of keys) forgetSessionKey(key);
	sessionSnapshots.clear();
	sessionBuffers.clear();
	overflowingSessions.clear();
	clearPathSnapshots();
	clearBackgroundSamplers();
	clearQueueImages();
}

export function measureBackgroundRate(event: AgentEvent, now: number): void {
	sampleBackgroundRate(bound, event, now, snapshotFor(event.sessionKey));
}

/** Drop a replay superseded by a newer transcript. */
export function discardSessionReplay(key: string | undefined): void {
	if (!key || replayKey !== key) return;
	stopReplay();
}

/**
 * Puts a session's snapshot and buffered events back on screen.
 *
 * Returns true when the caller must load history (missing or incomplete
 * snapshot, or overflowed buffer). Replay keeps arrival times so throughput is not
 * compressed into the moment the user switched back.
 */
export function restoreSession(api: StoreApi, key: string | undefined, open?: PiStatusPayload): boolean {
	const { get, set } = api;
	// Back on screen: its rate is measured by the full sampler behind `liveRate`
	// again, so the background one must not carry stale counters into the replay.
	forgetBackgroundSampler(key);
	// A replay still folding another session's events is not needed anymore:
	// that view is the caller's snapshot, and the unfolded rest goes back to
	// its buffer.
	if (replayKey !== undefined && replayKey !== key) abortReplay();
	const snapshot = snapshotFor(key);
	const overflowed = key ? overflowingSessions.has(key) : false;
	const events = key ? takeBufferedEvents(key) : [];
	if (key) {
		sessionSnapshots.delete(key);
		overflowingSessions.delete(key);
	}

	const load = () => {
		if (!open) return true;
		if (key && open.liveReplay) replayedThrough.set(key, open.liveReplay.through);
		if (open.transcript || open.liveReplay) set(openTranscript(open, events, useUiStore.getState().locale));
		return !open.transcript;
	};

	if (snapshot && !overflowed) {
		// A read interrupted by a switch must be issued again, even when the
		// same session key is restored before the first reply arrives.
		set({ ...pickView(snapshot), transcriptRead: undefined, loadingEarlier: false });
		if (typeof document !== "undefined") document.title = snapshot.title ?? "";
		if (snapshot.transcriptRead !== undefined) {
			// Full history reload will supersede buffered events; avoid replaying them on top.
			discardSessionReplay(key);
			return load();
		}
		if (events.length > 0) {
			// Fold the buffered events in slices (see `pumpReplay`); the first
			// slice runs here so the view shows progress at once. Each event
			// carries its own arrival time, so this session's rate is measured
			// over its own windows rather than over the time the user was looking
			// at another session.
			replayKey = key;
			replayQueue = events;
			pumpReplay();
		}
		return false;
	}

	get().resetTranscript();
	return load();
}

/**
 * Drops the blank marker once the session behind `path` holds something.
 *
 * "New session" stays blocked only while the session it opened has no messages;
 * a process that exits or a file that disappears can never be focused again, so
 * its marker must go with it.
 */
export function markSessionUsed(path: string | undefined): void {
	if (!path) return;
	const { activePath, blankSessionPath, activeWorkspaceKey, workspaces } = bound.get();
	if (blankSessionPath === path) return bound.set({ blankSessionPath: undefined });
	if (path === activePath) return;
	// A background process can receive its first message or retire while another folder is active.
	for (const key in workspaces) {
		const view = workspaces[key];
		if (key === activeWorkspaceKey || view?.blankSessionPath !== path) continue;
		bound.set({ workspaces: { ...workspaces, [key]: { ...view, blankSessionPath: undefined } } });
		break;
	}
}

/** The echo replaces the optimistic row by its streaming mark. */
export function pushOptimisticUser(text: string, images: ImageContent[] | undefined): string {
	const id = nextId("user");
	bound.set((state) => ({
		items: [...state.items, { id, kind: "user", text, images, timestamp: Date.now(), streaming: true }],
		transcriptFocus: { bottom: true, nonce: (state.transcriptFocus?.nonce ?? 0) + 1 },
	}));
	return id;
}

/** The send may finish after the user has moved its session to another column. */
export function removeOptimisticUser(id: string, key: string): void {
	const remove = (items: PiStore["items"]) => items.filter((item) => item.id !== id || !item.streaming);
	const snapshot = sessionSnapshots.get(key);
	if (snapshot) snapshot.items = remove(snapshot.items);
	bound.set((state) => ({
		...((state.activeSessionKey ?? "") === key ? { items: remove(state.items) } : {}),
		extraPanes: state.extraPanes.map((pane) =>
			pane.sessionKey === key ? { ...pane, view: { ...pane.view, items: remove(pane.view.items) } } : pane,
		),
	}));
}
