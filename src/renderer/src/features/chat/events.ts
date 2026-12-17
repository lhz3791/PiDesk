import type { AgentEvent } from "@shared/protocol/types";

import { applyDocumentTitle } from "../../app/document-title";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { t } from "../../i18n";
import {
	applyToolPatches,
	assistantChars,
	calibrateCharsPerToken,
	estimateTokens,
	generatedChars,
	liveRate,
	nextId,
	nextRateSample,
	reduceEvent,
	settledRate,
	timeToFirstToken,
} from "./model";
import {
	bufferSessionEvent,
	forgetBackgroundSampler,
	isReplayingBufferedEvents,
	markSessionUsed,
	measureBackgroundRate,
	queueLiveEvent,
} from "./buffers";
import { notifyRunComplete } from "./notifications";
import { handleSessionProgress } from "./progress";
import { foldPaneEvent } from "../split/model";
import { alignQueueKind } from "./lib/queue";

/** Holds the repeated reads one turn triggers to one per window. */
function makeThrottledRead(interval: number, read: () => void): () => void {
	let lastRead = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	return () => {
		const wait = interval - (Date.now() - lastRead);
		if (wait <= 0) {
			lastRead = Date.now();
			read();
			return;
		}
		if (timer !== undefined) return;
		timer = setTimeout(() => {
			timer = undefined;
			lastRead = Date.now();
			read();
		}, wait);
	};
}

const LIVE_GIT_INTERVAL = 800;
const LIVE_STATS_INTERVAL = 1000;

/** Updates sidebar running/finished/rate flags and clears any completed auto-continue wait. */
function sidebarRunPatch(
	prev: PiStore,
	path: string,
	sessionKey: string | undefined,
	running: boolean,
	markFinished: boolean,
): Partial<PiStore> {
	const finishedSessions = { ...prev.finishedSessions };
	if (markFinished) finishedSessions[path] = true;
	else delete finishedSessions[path];
	const sessionRates = { ...prev.sessionRates };
	delete sessionRates[path];
	return {
		runningSessions: { ...prev.runningSessions, [path]: running },
		autoContinue: prev.autoContinue?.sessionKey === sessionKey ? null : prev.autoContinue,
		finishedSessions,
		sessionRates,
	};
}

/** Folds one pi event into the store; one write per event on the streaming path. */
export function createEventHandler(api: StoreApi): PiStore["handleEvent"] {
	const { get, set } = api;
	const scheduleLiveGitRefresh = makeThrottledRead(LIVE_GIT_INTERVAL, () => void get().refreshGit());
	const scheduleLiveStatsRefresh = makeThrottledRead(LIVE_STATS_INTERVAL, () => void get().refreshStats());
	return (event: AgentEvent, observedAt?: number) => {
		const state = get();
		// Everything time-based below (TTFT, the rate windows, the settled span) uses
		// this one clock, so a replayed background event is timed by its arrival.
		const now = observedAt ?? Date.now();
		// A pane is on screen just like the active column: its run finishing needs no
		// green dot and no banner, because the user watched it happen.
		const isBackground = event.sessionKey !== undefined && event.sessionKey !== state.activeSessionKey;
		const paneEntry = state.extraPanes.find(
			(entry) =>
				(event.sessionKey !== undefined && entry.sessionKey === event.sessionKey) ||
				(event.sessionPath !== undefined && entry.path === event.sessionPath),
		);
		const shownInPane = paneEntry !== undefined;

		// A replay of this session's buffered events is still folding; handling a
		// live event now would fold it ahead of older ones. It joins the queue and
		// keeps live semantics when its slice comes up.
		if (queueLiveEvent(event, now)) return;

		// A message turns the blank new session into a real conversation. Clearing
		// the marker here is what lets "New session" spawn the next one.
		if (event.type === "message_start" || event.type === "message_end") markSessionUsed(event.sessionPath);

		// pi appends a message to the session file as soon as it ends, so the row's
		// count can follow the conversation instead of waiting for the run to settle.
		// Roles pi persists as plain message entries are exactly the ones the file
		// listing counts; custom, bash and summary messages live in other entries.
		// A replay of buffered background events describes messages that were already
		// counted when they arrived.
		if (event.type === "message_end" && event.sessionPath && !isReplayingBufferedEvents()) {
			const path = event.sessionPath;
			const role = event.message.role;
			if (role === "user" || role === "assistant" || role === "toolResult") {
				const modified = new Date(now).toISOString();
				// An untouched new session has no row until this message is stored, so a
				// listing that does not know the path has to re-read it now rather than
				// wait for the run to settle. A session in another project belongs to
				// that project's listing; re-reading the open folder's rows would never
				// find it, and the rail would keep counting a task it cannot see.
				const inActiveSessions = state.sessions.some((entry) => entry.path === path);
				if (!inActiveSessions) {
					const owner =
						paneEntry?.workspaceKey ??
						Object.keys(state.workspaces).find((key) =>
							(state.workspaces[key]?.sessions ?? []).some((entry) => entry.path === path),
						);
					if (owner && owner !== state.activeWorkspaceKey) void get().refreshWorkspaceSessions(owner);
					else void get().refreshSessions();
				} else {
					set((prev) =>
						prev.sessions.some((entry) => entry.path === path)
							? {
									sessions: prev.sessions.map((entry) =>
										entry.path === path ? { ...entry, messageCount: entry.messageCount + 1, modified } : entry,
									),
								}
							: prev,
					);
				}
			}
		}

		// Background lifecycle events update sidebar flags in one store write and
		// then fold into a split pane or buffer for later replay. Active lifecycle
		// events are folded with their transcript/session updates below in a single
		// `set()` so the UI only reconciles once per lifecycle transition.
		if (isBackground) {
			if (event.type === "agent_settled") {
				const path = event.sessionPath;
				const finished = Boolean(path) && !shownInPane && !event.aborted;
				const bumpGit = !isReplayingBufferedEvents();
				if (path || bumpGit) {
					if (event.sessionKey) forgetBackgroundSampler(event.sessionKey);
					set((prev) => ({
						...(path ? sidebarRunPatch(prev, path, event.sessionKey, false, finished) : {}),
						...(bumpGit ? { gitEpoch: prev.gitEpoch + 1 } : {}),
					}));
				}
				if (!event.aborted && !shownInPane) notifyRunComplete(state, event.sessionKey, event.sessionPath);
			} else if (event.type === "agent_start" && event.sessionPath) {
				const path = event.sessionPath;
				if (event.sessionKey) forgetBackgroundSampler(event.sessionKey);
				set((prev) => sidebarRunPatch(prev, path, event.sessionKey, true, false));
			} else if (event.type === "session_info_changed" && event.name && event.sessionPath) {
				const name = event.name;
				const path = event.sessionPath;
				if (state.sessions.some((entry) => entry.path === path)) {
					set((prev) =>
						prev.sessions.some((entry) => entry.path === path)
							? { sessions: prev.sessions.map((entry) => (entry.path === path ? { ...entry, name } : entry)) }
							: prev,
					);
				}
			}

			// A background run still fills its row's dot, so its deltas are measured here;
			// the transcript itself stays buffered below.
			measureBackgroundRate(event, now);

			// A split pane is a second live transcript: it folds its own process's events
			// instead of buffering them, so every pane streams while the main column
			// keeps the session the user is typing into.
			if (paneEntry) {
				const view = foldPaneEvent(paneEntry.view, event, now);
				set((prev) => ({
					extraPanes: prev.extraPanes.map((entry) =>
						entry.path === paneEntry.path
							? { ...entry, sessionKey: entry.sessionKey ?? event.sessionKey, view }
							: entry,
					),
				}));
				return;
			}

			// The UI shows one process at a time. Everything else keeps running, but its
			// events wait for the user to come back to that session.
			bufferSessionEvent(event.sessionKey!, event, now);
			return;
		}

		// The desktop's own continuation: it belongs to the session on screen, and
		// the composer shows the wait with a stop action. A cancellation clears it;
		// a new schedule replaces whatever wait was showing.
		if (event.type === "auto_continue") {
			if (event.cancelled) {
				set((prev) => (prev.autoContinue?.sessionKey === event.sessionKey ? { autoContinue: null } : {}));
			} else {
				set({
					autoContinue: {
						sessionKey: event.sessionKey ?? state.activeSessionKey ?? "",
						...(event.sessionPath ? { sessionPath: event.sessionPath } : {}),
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
						delayMs: event.delayMs,
					},
				});
			}
			return;
		}

		// A tool call that ends is where pi's writes to the workspace become
		// visible, so the git panel re-reads its line counts while the run is
		// still going instead of waiting for the whole turn to settle.
		if (event.type === "tool_execution_end") scheduleLiveGitRefresh();

		// The context gauge describes pi's session, not the transcript, so it is read
		// back from pi once a saved message has moved the projection.
		if (event.type === "message_end" && !isReplayingBufferedEvents()) scheduleLiveStatsRefresh();

		if (event.type === "queue_update") {
			const nextSteering = event.steering ?? [];
			const nextFollowUp = event.followUp ?? [];
			const sessionKey = event.sessionKey ?? state.activeSessionKey ?? "";
			set((prev) => ({
				queue: { steering: nextSteering, followUp: nextFollowUp },
				queueImages: {
					steering: alignQueueKind(
						sessionKey,
						"steering",
						prev.queue.steering,
						prev.queueImages.steering,
						nextSteering,
					),
					followUp: alignQueueKind(
						sessionKey,
						"followUp",
						prev.queue.followUp,
						prev.queueImages.followUp,
						nextFollowUp,
					),
				},
			}));
			return;
		}
		if (event.type === "session_info_changed") {
			if (event.name) {
				const name = event.name;
				applyDocumentTitle(name);
				set((prev) => {
					const targetPath = event.sessionPath ?? prev.activePath;
					const hasRow = Boolean(targetPath) && prev.sessions.some((entry) => entry.path === targetPath);
					return {
						session: prev.session ? { ...prev.session, sessionName: name } : prev.session,
						// Keep the sidebar row in step with the rename; a live session has no
						// file entry to re-read yet.
						...(hasRow
							? {
									sessions: prev.sessions.map((entry) => (entry.path === targetPath ? { ...entry, name } : entry)),
								}
							: {}),
					};
				});
			}
			return;
		}
		if (event.type === "thinking_level_changed") {
			set((prev) => (prev.session ? { session: { ...prev.session, thinkingLevel: event.level } } : prev));
			return;
		}
		if (handleSessionProgress(api, event)) return;
		if (event.type === "agent_start") {
			const path = event.sessionPath;
			if (event.sessionKey) forgetBackgroundSampler(event.sessionKey);
			set((prev) => ({
				...(path ? sidebarRunPatch(prev, path, event.sessionKey, true, false) : {}),
				session: prev.session ? { ...prev.session, isStreaming: true } : prev.session,
				// The wait was for the turn that is now starting.
				autoContinue: prev.autoContinue?.sessionKey === event.sessionKey ? null : prev.autoContinue,
				liveRate: undefined,
				rateSample: undefined,
				rateStartedAt: undefined,
				firstTokenAt: undefined,
				lastTokenAt: undefined,
				ttft: undefined,
				// A new run restarts the task timer; the previous run's length is gone
				// because the bar describes the work on screen.
				runStartedAt: now,
				runSettledAt: undefined,
			}));
			return;
		}
		if (event.type === "agent_settled") {
			const path = event.sessionPath;
			const bumpGit = !isReplayingBufferedEvents();
			if (event.sessionKey) forgetBackgroundSampler(event.sessionKey);
			// Collapse sidebar status, gitEpoch bump, partial streaming flush, and
			// run-clock settle into a single store write.
			set((prev) => {
				const patch: Partial<PiStore> = {
					...(path ? sidebarRunPatch(prev, path, event.sessionKey, false, false) : {}),
					...(bumpGit ? { gitEpoch: prev.gitEpoch + 1 } : {}),
					session: prev.session ? { ...prev.session, isStreaming: false } : prev.session,
					...(prev.runStartedAt === undefined ? {} : { runSettledAt: now }),
					...(prev.ttft === undefined ? { rateStartedAt: undefined } : {}),
				};
				if (prev.streaming && (prev.streaming.text || prev.streaming.thinking)) {
					patch.items = [
						...prev.items,
						{
							id: prev.streaming.itemId,
							kind: "assistant" as const,
							text: prev.streaming.text,
							thinking: prev.streaming.thinking || undefined,
							timestamp: prev.streaming.timestamp,
							// A run that died on a provider error settles here instead of
							// through message_end; the reason it carried must survive.
							...(prev.streaming.streamError
								? { errorMessage: prev.streaming.streamError, stopReason: "error" as const }
								: {}),
						},
					];
					patch.streaming = null;
				} else if (prev.streaming) {
					patch.streaming = null;
				}
				return patch;
			});
			if (!event.aborted && !shownInPane) notifyRunComplete(state, event.sessionKey, event.sessionPath);
			if (event.aborted) get().pushNotice("warning", t("store.runAborted"));
			// Keep the last measured rate visible until the next run starts; it
			// describes the response that just settled, not a live stream.
			void Promise.all([get().refreshState(), get().refreshSessions()]);
			return;
		}

		// The wait for a first token is the wait for the model, and pi emits the
		// assistant `message_start` only once the provider has responded at all — its
		// timestamp was a millisecond before the first delta in every measured run, so
		// timing from there reported 0.0s for a request that took seconds. `turn_start`
		// is the event that marks the request going out, so the wait is timed from it.
		if (event.type === "turn_start") {
			set({ rateStartedAt: now, ttft: undefined });
			return;
		}

		const reduction = reduceEvent(event, state.streaming);

		// One store write per event. Every field below is computed from the state
		// captured on entry (the handler is synchronous), and folding them together
		// keeps a streamed delta from notifying subscribers several times over.
		const patch: Partial<PiStore> = {};

		// Each assistant message restarts its own token count, so the previous
		// sample cannot be used as a baseline (it would read as a negative delta).
		// A message whose turn this view never saw (a restored snapshot, an extension's
		// own message) starts the wait here instead; a reading still on screen belongs
		// to the finished turn, so this message begins a new wait.
		if (event.type === "message_start" && event.message.role === "assistant") {
			const freshWait = state.ttft !== undefined || state.rateStartedAt === undefined;
			Object.assign(patch, {
				rateSample: { tokens: 0, timestamp: now },
				...(freshWait ? { rateStartedAt: now, ttft: undefined } : {}),
				firstTokenAt: undefined,
				lastTokenAt: undefined,
			});
		}

		// Throughput is measured on the streamed characters, not on `usage.output`:
		// Anthropic-style and OpenAI-style providers alike only report the real
		// output-token count in the final event, which would leave the status bar
		// empty for every response. Text, thinking and tool-call arguments all count
		// as generated tokens.
		if (event.type === "message_update") {
			const nextStreaming = reduction.streaming === undefined ? state.streaming : reduction.streaming;
			if (nextStreaming) {
				const tokens = estimateTokens(generatedChars(nextStreaming), state.charsPerToken);
				if (state.firstTokenAt === undefined) {
					// The first generated token ends the wait. It also anchors the rate, so the
					// pause before it is reported as TTFT instead of lowering tok/s.
					if (tokens > 0) {
						const ttft = timeToFirstToken(state.rateStartedAt, now);
						Object.assign(patch, {
							firstTokenAt: now,
							lastTokenAt: now,
							rateSample: { tokens, timestamp: now },
							...(ttft !== undefined ? { ttft } : {}),
						});
					}
				} else {
					const previous = state.rateSample ?? { tokens: 0, timestamp: state.firstTokenAt };
					const sample = nextRateSample(previous, tokens, now);
					if (sample !== undefined && sample !== previous) {
						const rate = liveRate(previous, sample, state.liveRate);
						// Mirrored for the sidebar row, which reads rates by session path.
						const path = event.sessionPath ?? state.session?.sessionFile;
						Object.assign(patch, {
							rateSample: sample,
							lastTokenAt: now,
							liveRate: rate ?? state.liveRate,
							...(rate !== undefined && path ? { sessionRates: { ...state.sessionRates, [path]: rate } } : {}),
						});
					} else if (tokens > previous.tokens) {
						// A token arrived inside the current sampling window. The settled rate is
						// measured to the last observed token, so the window end moves with it.
						patch.lastTokenAt = now;
					}
				}
			}
		}

		// The provider's own token count is authoritative once the message ends. It
		// also calibrates the character heuristic for the next live estimate.
		if (event.type === "message_end" && event.message.role === "assistant") {
			const usage = (event.message as { usage?: { output?: number } }).usage;
			// Measured from first to last observed token: a window that no token spanned
			// (one buffered burst, or a provider that never streams) is not a measurement,
			// so it reports nothing rather than dividing by the burst's microseconds.
			const rate = settledRate(usage?.output, state.firstTokenAt, state.lastTokenAt);
			const streamedChars = state.streaming ? generatedChars(state.streaming) : 0;
			// A message can arrive without deltas (a provider that does not stream), so fall
			// back to the settled content instead of losing the calibration sample.
			const chars = streamedChars > 0 ? streamedChars : assistantChars(event.message);
			const charsPerToken = calibrateCharsPerToken(state.charsPerToken, chars, usage?.output);
			const path = event.sessionPath ?? state.session?.sessionFile;
			Object.assign(patch, {
				...(rate ? { liveRate: rate } : {}),
				...(rate && path ? { sessionRates: { ...state.sessionRates, [path]: rate } } : {}),
				...(charsPerToken !== undefined && charsPerToken !== state.charsPerToken ? { charsPerToken } : {}),
			});
		}

		if (reduction.streaming !== undefined) patch.streaming = reduction.streaming;

		if (reduction.append?.length) {
			patch.items = [...state.items, ...reduction.append];
		}

		if (reduction.userEcho) {
			const echo = reduction.userEcho;
			// Prefer a pending row with the same text. Falling back to the first pending
			// row keeps extension-transformed echoes working, without letting a stale row
			// from a handled prompt consume this message's echo.
			const matching = state.items.findIndex(
				(item) => item.kind === "user" && item.streaming && item.text === echo.text,
			);
			const index =
				matching !== -1 ? matching : state.items.findIndex((item) => item.kind === "user" && item.streaming);
			if (index === -1) {
				// A user message we did not originate (extension or resumed run).
				patch.items = [
					...state.items,
					{
						id: nextId("user"),
						kind: "user" as const,
						text: echo.text,
						images: echo.images,
						displayKey: echo.displayKey,
						timestamp: echo.timestamp,
					},
				];
			} else {
				const items = [...state.items];
				const current = items[index]!;
				items[index] = {
					...current,
					text: echo.text,
					displayKey: echo.displayKey,
					images: echo.displayKey || echo.images?.length ? echo.images : current.images,
					streaming: false,
					timestamp: echo.timestamp,
				};
				patch.items = items;
			}
		}

		if (reduction.toolPatches?.length) {
			patch.tools = applyToolPatches(state.tools, reduction.toolPatches);
		}

		if (Object.keys(patch).length > 0) set(patch);
	};
}
