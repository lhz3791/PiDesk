import type { QueueKind } from "@shared/domain/queue";
import type { TranscriptMessage } from "@shared/protocol/types";
import { errorMessage } from "@shared/domain/errors";

import { applyDocumentTitle } from "../../app/document-title";
import { useUiStore } from "../../app/settings-store";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { t } from "../../i18n";
import { matchForkEntry } from "../sessions/model";
import { bindBuffers, pushOptimisticUser, removeOptimisticUser, restoreSession } from "./buffers";
import { forgetQueueImages, rememberQueueImages } from "./lib/queue";
import { createEventHandler } from "./events";
import { itemsFromMessages, resetIds, toolsFromMessages } from "./model";

/**
 * Drops one queued message and leaves the rest in their original order.
 *
 * pi's RPC can only clear the whole queue, so removal is clear-then-resend: the
 * messages the user kept go back, with the attachments remembered for them. The
 * optimistic write keeps the badges from flashing empty while pi confirms.
 * Returns false when pi refused, leaving the queue exactly as it was.
 */
async function takeQueuedMessage(api: StoreApi, kind: QueueKind, index: number): Promise<boolean> {
	const { get, set } = api;
	const state = get();
	const steering = [...state.queue.steering];
	const followUp = [...state.queue.followUp];
	const steeringImages = [...state.queueImages.steering];
	const followUpImages = [...state.queueImages.followUp];
	const removed = (kind === "steering" ? steering : followUp).splice(index, 1)[0];
	if (removed === undefined) return false;
	(kind === "steering" ? steeringImages : followUpImages).splice(index, 1);
	try {
		await window.pi.clearQueue();
		set({ queue: { steering, followUp }, queueImages: { steering: steeringImages, followUp: followUpImages } });
		// Re-queuing only makes sense while the run the messages wait on is still
		// going; a settled run has already taken or dropped its queue.
		if (!get().session?.isStreaming) return true;
		const sessionKey = get().activeSessionKey ?? "";
		for (const [item, images] of steering.map((text, position) => [text, steeringImages[position]] as const)) {
			rememberQueueImages(sessionKey, "steering", item, images);
			await window.pi.steer(item, images);
		}
		for (const [item, images] of followUp.map((text, position) => [text, followUpImages[position]] as const)) {
			rememberQueueImages(sessionKey, "followUp", item, images);
			await window.pi.followUp(item, images);
		}
		return true;
	} catch (error) {
		get().pushNotice("error", errorMessage(error));
		return false;
	}
}

/**
 * Stops an active run before editing or forking a message so the user can
 * branch or rewrite mid-response without hitting Stop first.
 */
async function stopActiveRunForEdit(api: StoreApi): Promise<void> {
	const { get, set } = api;
	const state = get();
	const hasQueue = state.queue.steering.length > 0 || state.queue.followUp.length > 0;
	const busy = Boolean(state.session?.isStreaming || state.session?.isCompacting || state.autoContinue) || hasQueue;
	if (!busy) return;
	// Drop any scheduled auto-continue and clear queued prompts before aborting
	// so nothing starts another turn while pi unwinds the current one.
	set({
		autoContinue: null,
		queue: { steering: [], followUp: [] },
		queueImages: { steering: [], followUp: [] },
	});
	if (hasQueue && window.pi.clearQueue) {
		await window.pi.clearQueue();
	}
	await window.pi.abort();
	set((prev) => ({
		streaming: null,
		session: prev.session ? { ...prev.session, isStreaming: false, isCompacting: false } : prev.session,
	}));
}

/** Transcript, prompt queue, background buffers and the pi event reducer. */
export function createChatActions(
	api: StoreApi,
): Pick<
	PiStore,
	| "resetTranscript"
	| "activateSession"
	| "sendPrompt"
	| "steerRun"
	| "abort"
	| "removeQueuedMessage"
	| "editQueuedMessage"
	| "forkFromEntry"
	| "forkFromMessage"
	| "revertMessage"
	| "loadTranscript"
	| "focusTranscriptItem"
	| "openSearch"
	| "closeSearch"
	| "handleEvent"
> {
	bindBuffers(api);
	const { get, set } = api;
	const handleEvent = createEventHandler(api);
	let branchActionInFlight = false;

	const applyForkFromEntry = async (entryId: string) => {
		const outcome = await window.pi.fork(entryId);
		if (outcome.cancelled) {
			get().pushNotice("info", t("store.forkCancelled"));
			return;
		}
		// Clear any in-flight stream snapshot before reloading so a late
		// `agent_settled` event cannot append the aborted reply onto the fork.
		set({ streaming: null });
		// Forking moved the active branch onto that message: the transcript
		// loses everything after it, and the prompt goes back into the composer
		// for editing — pi's own fork flow, minus the terminal.
		await get().loadTranscript();
		// pi forked into a new session file, so the view, the sidebar and the
		// archive/delete actions must follow it instead of the old path.
		await get().refreshState();
		await get().refreshSessions();
		if (typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent("pi:set-editor-text", { detail: outcome.text }));
		}
	};

	return {
		resetTranscript() {
			resetIds();
			// Extension titles and session names are per-session state, not app state.
			applyDocumentTitle("");
			set({
				items: [],
				tools: {},
				streaming: null,
				// A wait belongs to the session that scheduled it, never to the next one.
				autoContinue: null,
				stats: null,
				liveRate: undefined,
				rateSample: undefined,
				rateStartedAt: undefined,
				firstTokenAt: undefined,
				lastTokenAt: undefined,
				ttft: undefined,
				runStartedAt: undefined,
				runSettledAt: undefined,
				// Widgets, status entries and the prompt queue come from the session's
				// own extension events. A view restored from a snapshot replays them, so
				// a fresh activation (new process, or an overflowed buffer) must not
				// inherit the session that was on screen before.
				queue: { steering: [], followUp: [] },
				// A jump belongs to the transcript that asked for it, not to the next one.
				transcriptFocus: undefined,
				// A find bar is a question about one conversation; the switch answers it
				// by closing the bar instead of pointing it at matches that are gone.
				searchOpen: false,
				queueImages: { steering: [], followUp: [] },
				widgets: {},
				statusEntries: {},
			});
		},

		activateSession(key) {
			return restoreSession(api, key);
		},

		async sendPrompt(text, images) {
			const trimmed = text.trim();
			if (!trimmed && !images?.length) return false;

			// While a run streams, sending steers into the active run directly instead
			// of queueing a follow-up behind it.
			if (get().session?.isStreaming) {
				return get().steerRun(text, images);
			}

			const optimisticId = pushOptimisticUser(trimmed, images);
			const sessionKey = get().activeSessionKey ?? "";
			// A race can turn an idle prompt into a queued one; keep its attachments
			// available to the queue_update that names it. A started prompt is echoed
			// with its own images, so the pending copy is dropped below.
			rememberQueueImages(sessionKey, "followUp", trimmed, images);

			try {
				const result = await window.pi.prompt({ message: trimmed, images });
				if (result?.disposition !== "queued") forgetQueueImages(sessionKey, "followUp", trimmed);
				// An extension input handler can consume the prompt (`handled`): pi then
				// never echoes the user message, so an optimistic row would stay pending
				// forever and steal the next echo's match.
				if (result?.disposition === "handled") removeOptimisticUser(optimisticId);
				return true;
			} catch (error) {
				// Roll the optimistic entry back when pi rejects the prompt outright.
				forgetQueueImages(sessionKey, "followUp", trimmed);
				removeOptimisticUser(optimisticId);
				get().pushNotice("error", errorMessage(error));
				return false;
			}
		},

		async steerRun(text, images) {
			const trimmed = text.trim();
			if (!trimmed && !images?.length) return false;
			// A steer joins the conversation mid-run, so it echoes optimistically and
			// pi's echo replaces it — unlike a queued send, which stays in the badge.
			const optimisticId = pushOptimisticUser(trimmed, images);
			const sessionKey = get().activeSessionKey ?? "";
			rememberQueueImages(sessionKey, "steering", trimmed, images);

			try {
				const result = await window.pi.steer(trimmed, images);
				if (result === "handled") {
					forgetQueueImages(sessionKey, "steering", trimmed);
					removeOptimisticUser(optimisticId);
				}
				return true;
			} catch (error) {
				forgetQueueImages(sessionKey, "steering", trimmed);
				removeOptimisticUser(optimisticId);
				get().pushNotice("error", errorMessage(error));
				return false;
			}
		},

		async abort() {
			// A pending auto-continuation has no run to abort, but `pi:abort` takes the
			// session back from autopilot in the main process. Drop the wait here first
			// so the stop button responds even while the IPC round trip is in flight.
			set({ autoContinue: null });
			try {
				await window.pi.abort();
			} catch (error) {
				get().pushNotice("error", errorMessage(error));
			}
		},

		async removeQueuedMessage(kind, index) {
			return takeQueuedMessage(api, kind, index);
		},

		async editQueuedMessage(kind, index) {
			const state = get();
			const text = (kind === "steering" ? state.queue.steering : state.queue.followUp)[index];
			if (text === undefined) return;
			const images = (kind === "steering" ? state.queueImages.steering : state.queueImages.followUp)[index];
			// A queued message belongs to pi and is delivered when the run reaches it,
			// so editing means taking it back out first: the badge leaves the queue and
			// the draft returns to the composer with the images it was sent with. Only a
			// removal that succeeded may restore the text, or the same prompt would be
			// both queued and in the composer.
			if (!(await takeQueuedMessage(api, kind, index))) return;
			if (typeof window === "undefined") return;
			// An empty array still replaces the composer's attachments: the text it
			// replaces was sent without them, so keeping the old ones would attach the
			// wrong images to an unrelated prompt.
			window.dispatchEvent(new CustomEvent("pi:set-editor-text", { detail: { text, images: images ?? [] } }));
		},

		async forkFromEntry(entryId) {
			if (branchActionInFlight) return;
			branchActionInFlight = true;
			try {
				await stopActiveRunForEdit(api);
				await applyForkFromEntry(entryId);
			} catch (error) {
				get().pushNotice("error", t("store.forkFailed"), errorMessage(error));
			} finally {
				branchActionInFlight = false;
			}
		},

		async forkFromMessage(text) {
			if (branchActionInFlight) return;
			branchActionInFlight = true;
			try {
				await stopActiveRunForEdit(api);
				const points = await window.pi.getForkMessages();
				const entryId = matchForkEntry(points, text);
				if (!entryId) {
					get().pushNotice("warning", t("store.forkNotFound"));
					return;
				}
				await applyForkFromEntry(entryId);
			} catch (error) {
				get().pushNotice("error", t("store.forkFailed"), errorMessage(error));
			} finally {
				branchActionInFlight = false;
			}
		},

		async revertMessage(text, fromEnd) {
			if (branchActionInFlight) return;
			branchActionInFlight = true;
			try {
				await stopActiveRunForEdit(api);
				// The transcript has no entry ids, so a row names its prompt by text;
				// `fromEnd` tells two identical prompts apart.
				const points = await window.pi.getForkMessages();
				const entryId = matchForkEntry(points, text, fromEnd);
				if (!entryId) {
					get().pushNotice("warning", t("store.revertNotFound"));
					return;
				}
				const outcome = await window.pi.revert(entryId);
				set({ streaming: null });
				// The message left the branch, so the transcript loses it and everything
				// its reply did; the prompt goes back into the composer, images included,
				// ready to be edited and sent again.
				await get().loadTranscript();
				// The reply may have changed the model or the statistics; the shortened
				// session can be renamed, pinned and deleted like any other.
				await get().refreshState();
				await get().refreshSessions();
				if (typeof window !== "undefined") {
					window.dispatchEvent(
						new CustomEvent("pi:set-editor-text", {
							// Always an array: the prompt that came back is the composer's whole
							// content, so an image-less message clears the images it replaces.
							detail: { text: outcome.text, images: outcome.images ?? [] },
						}),
					);
				}
			} catch (error) {
				get().pushNotice("error", t("store.revertFailed"), errorMessage(error));
			} finally {
				branchActionInFlight = false;
			}
		},

		focusTranscriptItem(id) {
			// The nonce is what makes "jump to the same message" work twice: the id
			// alone would be an unchanged value the transcript has already consumed.
			set((state) => ({ transcriptFocus: { id, nonce: (state.transcriptFocus?.nonce ?? 0) + 1 } }));
		},

		openSearch() {
			set({ searchOpen: true });
		},

		closeSearch() {
			set({ searchOpen: false });
		},

		async loadTranscript() {
			try {
				const messages = (await window.pi.getMessages()) as TranscriptMessage[];
				set({
					items: itemsFromMessages(messages, useUiStore.getState().locale),
					tools: toolsFromMessages(messages),
				});
			} catch {
				// A fresh session has an empty transcript.
			}
		},

		handleEvent,
	};
}
