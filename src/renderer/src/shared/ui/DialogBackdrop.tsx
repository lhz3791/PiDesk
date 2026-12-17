import type { ReactNode } from "react";

import { useBackdropDismiss } from "../lib/use-dismiss";

/**
 * The scrim behind a modal.
 *
 * The dismissal rule lives here so every dialog shares it: the press must start
 * and end on the scrim, not merely produce a click whose target resolves to it
 * after a drag out of a field. A drag that leaves the dialog is a selection or a
 * scrollbar grab, and must not throw the form away.
 */
export function DialogBackdrop({ onDismiss, children }: { onDismiss: () => void; children: ReactNode }) {
	const handlers = useBackdropDismiss(onDismiss);
	return (
		<div className="dialog-backdrop" {...handlers}>
			{children}
		</div>
	);
}
