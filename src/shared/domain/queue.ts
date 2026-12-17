/**
 * Alignment of a prompt queue's text with the images that were sent with it.
 *
 * pi's `queue_update` event only names queued messages by text. The desktop app
 * still has to keep the attachments so editing the queue can put the remaining
 * messages back without silently stripping their images.
 */
import type { ImageContent } from "../protocol/types";

export type QueueKind = "steering" | "followUp";

/** An attachment-bearing message that has been sent but not yet seen in a queue_update. */
export interface QueuedImage {
	kind: QueueKind;
	text: string;
	images: ImageContent[];
}

interface QueueImageAlignment {
	images: Array<ImageContent[] | undefined>;
	/** Pending sends still waiting for a queue_update that names them. */
	pending: QueuedImage[];
}

/**
 * Maps the next queue's text onto the previous queue's images.
 *
 * Entries are matched by text in order, so duplicate prompts keep their own
 * attachments. A matching pending send is consumed even when the previous queue
 * already carried the image, which keeps a later queue_update from attaching the
 * same image twice.
 */
export function alignQueueImages(args: {
	kind: QueueKind;
	previous: readonly string[];
	previousImages: readonly (ImageContent[] | undefined)[];
	next: readonly string[];
	pending: readonly QueuedImage[];
}): QueueImageAlignment {
	const pending = [...args.pending];
	const usedPrevious = new Set<number>();
	const images = args.next.map((text) => {
		let previousIndex = -1;
		for (let index = 0; index < args.previous.length; index += 1) {
			if (!usedPrevious.has(index) && args.previous[index] === text) {
				previousIndex = index;
				break;
			}
		}
		const pendingIndex = pending.findIndex((entry) => entry.kind === args.kind && entry.text === text);
		const previousImages = previousIndex === -1 ? undefined : args.previousImages[previousIndex];
		const pendingImages = pendingIndex === -1 ? undefined : pending[pendingIndex]?.images;
		if (previousIndex !== -1) usedPrevious.add(previousIndex);
		if (pendingIndex !== -1) pending.splice(pendingIndex, 1);
		return previousImages?.length ? previousImages : pendingImages;
	});
	return { images, pending };
}
