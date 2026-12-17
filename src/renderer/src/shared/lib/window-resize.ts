/**
 * Window-resize guard.
 *
 * The frameless window's edges are native resize borders, and a scrollbar sits
 * right next to the right one. While any scrollbar is on screen the reader may
 * grab its thumb instead of the window edge, so the edge-resize logic has to
 * stand down: holds are reference-counted, and the window is only made
 * non-resizable for as long as at least one hold is active.
 */
export type SetWindowResizable = (resizable: boolean) => unknown;

/** Returns a `hold` function: each call keeps the window fixed until released. */
export function createResizeGuard(setWindowResizable: SetWindowResizable): () => () => void {
	let holds = 0;
	let resizable = true;
	const sync = () => {
		const next = holds === 0;
		if (next === resizable) return;
		resizable = next;
		try {
			void Promise.resolve(setWindowResizable(next)).catch(() => {
				// A closed window or disconnected client cannot take the call; the
				// scroll gesture itself must still work.
			});
		} catch {
			// Same: a failing transport never blocks scrolling.
		}
	};
	return () => {
		holds += 1;
		sync();
		let released = false;
		return () => {
			if (released) return;
			released = true;
			holds -= 1;
			sync();
		};
	};
}

/**
 * App-wide guard. A no-op on the web client, where the page has no window edge
 * to resize, and on the server-side tests where `window` does not exist.
 */
export const holdWindowResize = createResizeGuard((resizable) => {
	if (typeof window === "undefined") return;
	return window.pi?.setWindowResizable(resizable);
});

// A reload drops the renderer's holds; release the native window so it cannot
// stay fixed-size across the new document.
if (typeof window !== "undefined") {
	window.addEventListener("pagehide", () => {
		void Promise.resolve(window.pi?.setWindowResizable(true)).catch(() => {
			// The window may already be closing during unload.
		});
	});
}
