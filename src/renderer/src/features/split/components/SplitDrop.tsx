/**
 * The transcript as a drop target for sidebar sessions.
 *
 * Dragging a row here opens it as a split pane. The same hook runs on the whole
 * chat column, composer included, so the gesture works wherever the pointer
 * happens to be; the hint is a non-interactive overlay over that column.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

import { usePiStore } from "../../../app/store";
import { trackSessionTouch } from "../lib/session-touch";
import { hasSessionDrag, readSessionDrag } from "../model";

export function useSplitDropTarget(reveal: () => void) {
	const addSplitPane = usePiStore((state) => state.addSplitPane);
	const target = useRef<HTMLDivElement>(null);
	const [over, setOver] = useState(false);
	const depth = useRef(0);

	const reset = useCallback(() => {
		depth.current = 0;
		setOver(false);
	}, []);

	// A drag can end outside the column without a final `dragleave`; the row's
	// own `dragend` (and any drop) clears the hint.
	useEffect(() => {
		window.addEventListener("dragend", reset);
		window.addEventListener("drop", reset);
		return () => {
			window.removeEventListener("dragend", reset);
			window.removeEventListener("drop", reset);
		};
	}, [reset]);

	const startTouchDrag = useCallback(
		(event: TouchEvent, path: string, cwd: string) => {
			trackSessionTouch(event, {
				reveal,
				bounds: () => target.current?.getBoundingClientRect(),
				setOver,
				drop: () => void addSplitPane(path, cwd),
			});
		},
		[addSplitPane, reveal],
	);

	const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
		if (!hasSessionDrag(event.dataTransfer.types)) return;
		event.preventDefault();
		depth.current += 1;
		setOver(true);
	};

	const onDragOver = (event: DragEvent<HTMLDivElement>) => {
		if (!hasSessionDrag(event.dataTransfer.types)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "copy";
		if (!over) setOver(true);
	};

	const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
		// `types` can be empty by the time `dragleave` fires on some sources; the
		// enter/leave counter is the state that matters, and `dragend` is the reset.
		event.preventDefault();
		depth.current = Math.max(0, depth.current - 1);
		if (depth.current === 0) setOver(false);
	};

	const onDrop = (event: DragEvent<HTMLDivElement>) => {
		const session = readSessionDrag(event.dataTransfer);
		if (!session) return;
		event.preventDefault();
		// Keep the composer's window-level file drop from seeing this one.
		event.stopPropagation();
		reset();
		void addSplitPane(session.path, session.cwd);
	};

	return { over, startTouchDrag, targetProps: { ref: target, onDragEnter, onDragOver, onDragLeave, onDrop } };
}

/** The dashed target painted above the column while a session is dragged in. */
export function SplitDropHint({ visible }: { visible: boolean }) {
	if (!visible) return null;
	return <div className="split-drop-hint" aria-hidden="true" />;
}
