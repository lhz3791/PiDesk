interface TouchDropTarget {
	reveal(): void;
	bounds(): Pick<DOMRect, "left" | "right" | "top" | "bottom"> | undefined;
	setOver(over: boolean): void;
	drop(): void;
}

const HOLD_MS = 350;
const SLOP_PX = 8;

/** Keep a long-press drag on the touch event stream until the finger lifts. */
export function trackSessionTouch(start: TouchEvent, target: TouchDropTarget): void {
	const origin = start.touches[0];
	if (!origin || start.touches.length !== 1) return;
	const controller = new AbortController();
	const { signal } = controller;
	let dragging = false;

	const inside = ({ clientX: x, clientY: y }: Touch) => {
		const box = target.bounds();
		return !!box && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
	};

	const cancel = () => {
		controller.abort();
		if (dragging) target.setOver(false);
	};
	const move = (event: TouchEvent) => {
		const touch = event.touches[0];
		if (!touch || event.touches.length !== 1 || touch.identifier !== origin.identifier) return cancel();
		if (!dragging) {
			if (Math.hypot(touch.clientX - origin.clientX, touch.clientY - origin.clientY) < SLOP_PX) return;
			// Let an ordinary swipe scroll the list, even if it continues past the hold time.
			if (event.timeStamp - start.timeStamp < HOLD_MS) return cancel();
			dragging = true;
			target.reveal();
		}
		// Android can keep sending non-cancelable moves after a long press.
		if (event.cancelable) event.preventDefault();
		target.setOver(inside(touch));
	};
	const end = (event: TouchEvent) => {
		cancel();
		const touch = event.changedTouches[0];
		if (!dragging || !touch || touch.identifier !== origin.identifier) return;
		if (event.cancelable) event.preventDefault();
		if (inside(touch)) target.drop();
	};

	// WebView can fire dragstart and dragend together without ever delivering a
	// drop. Intercept that handoff before the row's desktop drag handler runs.
	const suppressNative = (event: Event) => {
		event.preventDefault();
		event.stopPropagation();
	};
	window.addEventListener("dragstart", suppressNative, { signal, capture: true });
	window.addEventListener("contextmenu", suppressNative, { signal, capture: true });

	// The source slides off screen during the gesture.
	window.addEventListener("touchmove", move, { signal, passive: false });
	window.addEventListener("touchend", end, { signal, passive: false });
	window.addEventListener("touchcancel", cancel, { signal });
	window.addEventListener("touchstart", cancel, { signal, capture: true });
	window.addEventListener("blur", cancel, { signal });
}
