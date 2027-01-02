/**
 * Renderer-side memory of queued attachments.
 *
 * pi's queue_update event only carries message text, so the images sent with a
 * steer/follow-up are remembered here until that update names the message, then
 * aligned into the store's parallel `queueImages` field. Entries are keyed by
 * session because a background session's update is buffered and replayed after
 * the user switches back; its images must survive that round trip.
 */
import { alignQueueImages, type QueuedImage, type QueueKind } from "@shared/domain/queue";
import type { ImageContent } from "@shared/protocol/types";

interface PendingQueueImage extends QueuedImage {
	sessionKey: string;
}

let pending: PendingQueueImage[] = [];

export function rememberQueueImages(
	sessionKey: string,
	kind: QueueKind,
	text: string,
	images: ImageContent[] | undefined,
): void {
	if (!images?.length) return;
	pending.push({ sessionKey, kind, text, images });
}

/** Removes the newest pending send for a prompt pi reported as handled or rejected. */
export function forgetQueueImages(sessionKey: string, kind: QueueKind, text: string): void {
	for (let index = pending.length - 1; index >= 0; index -= 1) {
		const entry = pending[index];
		if (entry?.sessionKey === sessionKey && entry.kind === kind && entry.text === text) {
			pending.splice(index, 1);
			return;
		}
	}
}

/** Aligns one side of the active session's queue and returns its images. */
export function alignQueueKind(
	sessionKey: string,
	kind: QueueKind,
	previous: readonly string[],
	previousImages: readonly (ImageContent[] | undefined)[],
	next: readonly string[],
): Array<ImageContent[] | undefined> {
	const matching = pending.filter((entry) => entry.sessionKey === sessionKey);
	const others = pending.filter((entry) => entry.sessionKey !== sessionKey);
	const alignment = alignQueueImages({ kind, previous, previousImages, next, pending: matching });
	pending = [...others, ...alignment.pending.map((entry) => ({ ...entry, sessionKey }))];
	return alignment.images;
}

/** A session whose process is gone can no longer deliver what its queue held. */
export function forgetQueueSession(sessionKey: string): void {
	pending = pending.filter((entry) => entry.sessionKey !== sessionKey);
}

export function clearQueueImages(): void {
	pending = [];
}
