import { supportsSteering } from "@shared/domain/harness";
import type { QueueKind } from "@shared/domain/queue";
import { errorMessage } from "@shared/domain/errors";

import { applyDocumentTitle } from "../../app/document-title";
import { useUiStore } from "../../app/settings-store";
import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { t } from "../../i18n";
import { matchForkEntry } from "../sessions/model";
import {
	bindBuffers,
	deletePathSnapshot,
	discardSessionReplay,
	pushOptimisticUser,
	removeOptimisticUser,
	restoreSession,
} from "./buffers";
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
		if (get().activeSessionKey !== state.activeSessionKey || get().opening) return;
	}
	await window.pi.abort();
	if (get().activeSessionKey !== state.activeSessionKey) return;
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
	| "loadEarlierMessages"
	| "focusTranscriptItem"
	| "openSearch"
	| "closeSearch"
	| "handleEvent"
> {
	bindBuffers(api);
	const { get, set } = api;
	const handleEvent = createEventHandler(api);
	let branchActionInFlight = false;

	const branch = async (
		action: "fork" | "revert",
		target: { entryId: string } | { text: string; fromEnd?: number },
	) => {
		const key = get().activeSessionKey;
		const current = () => key === get().activeSessionKey && !get().opening;
		if (branchActionInFlight || !get().activeCapabilities[action] || !current()) return;
		branchActionInFlight = true;
		try {
			await stopActiveRunForEdit(api);
			if (!current()) return;
			// Replayed OpenCode prompts and Pi tree rows carry native ids. For
			// live echoes count identical prompts backwards from the newest.
			const entryId =
				"entryId" in target
					? target.entryId
					: matchForkEntry(await window.pi.getForkMessages(), target.text, target.fromEnd);
			if (!current()) return;
			if (!entryId) {
				get().pushNotice("warning", t(action === "fork" ? "store.forkNotFound" : "store.revertNotFound"));
				return;
			}
			const outcome = await window.pi[action](entryId);
			if (!current()) return;
			if ("cancelled" in outcome && outcome.cancelled) {
				get().pushNotice("info", t("store.forkCancelled"));
				return;
			}

			set({ streaming: null });
			deletePathSnapshot(get().activePath);
			if ("sessionPath" in outcome && typeof outcome.sessionPath === "string") {
				// OpenCode leaves the source live. Activate the fork with its own
				// session key before handing the prompt to its composer.
				await get().switchSession(outcome.sessionPath);
				if (get().activePath !== outcome.sessionPath || get().status !== "ready" || get().opening) return;
			} else {
				await get().loadTranscript();
				await get().refreshState();
				await get().refreshSessions();
				if (!current()) return;
			}
			if (typeof window !== "undefined") {
				// An empty array clears the previous draft's attachments on edit.
				const detail =
					action === "revert" || outcome.images ? { text: outcome.text, images: outcome.images ?? [] } : outcome.text;
				window.dispatchEvent(new CustomEvent("pi:set-editor-text", { detail }));
			}
		} catch (error) {
			get().pushNotice("error", t(action === "fork" ? "store.forkFailed" : "store.revertFailed"), errorMessage(error));
		} finally {
			branchActionInFlight = false;
		}
	};

	return {
		resetTranscript() {
			resetIds();
			// Extension titles and session names are per-session state, not app state.
			applyDocumentTitle("");
			set({
				transcriptRead: undefined,
				transcriptOffset: 0,
				transcriptTotal: 0,
				loadingEarlier: false,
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

			if (get().session?.isStreaming) {
				if (!supportsSteering(get().activeCapabilities)) {
					get().pushNotice("info", t("composer.waitToSend"));
					return false;
				}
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
			// Codex echoes at the actual boundary in the stream. Inserting a row
			// early would put it ahead of the assistant text still being finalized.
			const optimisticId = get().activeCapabilities.directSteering ? undefined : pushOptimisticUser(trimmed, images);
			const sessionKey = get().activeSessionKey ?? "";
			if (optimisticId) rememberQueueImages(sessionKey, "steering", trimmed, images);

			try {
				const result = await window.pi.steer(trimmed, images);
				if (optimisticId && result === "handled") {
					forgetQueueImages(sessionKey, "steering", trimmed);
					removeOptimisticUser(optimisticId);
				}
				return true;
			} catch (error) {
				if (optimisticId) {
					forgetQueueImages(sessionKey, "steering", trimmed);
					removeOptimisticUser(optimisticId);
					get().pushNotice("error", errorMessage(error));
				} else {
					get().pushNotice("error", t("composer.guidanceFailed"), errorMessage(error));
				}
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

		forkFromEntry: (entryId) => branch("fork", { entryId }),
		forkFromMessage: (text, fromEnd, entryId) => branch("fork", entryId ? { entryId } : { text, fromEnd }),
		revertMessage: (text, fromEnd, entryId) => branch("revert", entryId ? { entryId } : { text, fromEnd }),

		focusTranscriptItem(id) {
			if (!get().items.some((item) => item.id === id) && get().transcriptOffset > 0) {
				void get().loadEarlierMessages(get().transcriptOffset);
			}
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

		async loadTranscript(range = "all") {
			const key = get().activeSessionKey;
			if (!key) return;
			const read = Symbol();
			set({ transcriptRead: read });
			try {
				const { items, tools } = get();
				const page =
					range === "tail" && window.pi.getMessagesPage
						? await window.pi.getMessagesPage(key, Number.MAX_SAFE_INTEGER)
						: undefined;
				const messages = page?.messages ?? (await window.pi.getMessages(key));
				if (get().activeSessionKey !== key || get().transcriptRead !== read) return;
				// A prompt, live event or earlier page may already have updated the cached view.
				if (range === "tail" && (get().items !== items || get().tools !== tools)) {
					set({ transcriptRead: undefined });
					return;
				}
				discardSessionReplay(key);
				set({
					transcriptRead: undefined,
					transcriptOffset: page?.offset ?? 0,
					transcriptTotal: page?.total ?? messages.length,
					loadingEarlier: false,
					items: itemsFromMessages(messages, useUiStore.getState().locale),
					tools: toolsFromMessages(messages),
				});
			} catch {
				// A native switch can reject this read before the renderer switches.
				// Leave the snapshot incomplete so returning to it retries the read.
			}
		},

		async loadEarlierMessages(limit = 80) {
			const state = get();
			const key = state.activeSessionKey;
			const offset = state.transcriptOffset;
			if (!key || state.loadingEarlier || offset <= 0 || !window.pi.getMessagesPage) return false;
			set({ loadingEarlier: true });
			try {
				const page = await window.pi.getMessagesPage(key, offset, limit);
				if (get().activeSessionKey !== key || get().transcriptOffset !== offset) return false;
				const locale = useUiStore.getState().locale;
				const earlierItems = itemsFromMessages(page.messages, locale);
				const earlierTools = toolsFromMessages(page.messages);
				set((prev) => ({
					loadingEarlier: false,
					transcriptOffset: page.offset,
					transcriptTotal: page.total,
					items: [...earlierItems, ...prev.items],
					tools: { ...earlierTools, ...prev.tools },
				}));
				return true;
			} catch {
				if (get().activeSessionKey === key) set({ loadingEarlier: false });
				return false;
			}
		},

		handleEvent,
	};
}
