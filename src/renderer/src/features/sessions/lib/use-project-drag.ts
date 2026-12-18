import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type PointerEvent as ReactPointerEvent,
	type RefObject,
} from "react";

/** Minimum pointer travel before a press turns into a project reorder drag. */
const DRAG_THRESHOLD_PX = 5;
/** Horizontal margin outside the tree within which a drag still keeps its target. */
const HORIZONTAL_SLOP_PX = 48;
/** Edge zone inside the scroll container that nudges scrolling during a drag. */
const AUTOSCROLL_EDGE_PX = 28;
const AUTOSCROLL_STEP_PX = 12;

export interface ProjectDropTarget {
	key: string;
	after: boolean;
}

export interface ProjectRect {
	key: string;
	top: number;
	bottom: number;
}

/** Initial viewport geometry of the 1:1 floating ghost row following the pointer. */
export interface ProjectDragGhost {
	key: string;
	width: number;
	height: number;
	x: number;
	y: number;
}

/**
 * Shared pointer-based drag controller for every project group in the sidebar tree.
 *
 * Pointer events with a portal-rendered 1:1 ghost replace HTML5 `draggable` here
 * because WebKitGTK renders native drag snapshots at 2x physical size on HiDPI
 * displays. One stable object keeps memoized `ProjectGroup` instances from
 * re-rendering on unrelated session updates.
 */
export interface ProjectDrag {
	enabled: boolean;
	dragging: string | null;
	ghost: ProjectDragGhost | null;
	target: ProjectDropTarget | null;
	onPointerDown(event: ReactPointerEvent<HTMLElement>, key: string): void;
	consumeSuppressedClick(): boolean;
}

/**
 * Decides whether a project dragged from `from` over `to` inserts after `to`.
 *
 * Dropping onto an adjacent project's shared edge would be a no-op, which feels
 * stuck when dragging onto a tall expanded folder's header; adjacent targets
 * therefore resolve directly to the opposite edge while non-adjacent targets
 * split at their vertical midpoint.
 */
export function projectDropAfter(
	order: readonly string[],
	from: string,
	to: string,
	ratio: number,
): boolean | undefined {
	const fromIndex = order.indexOf(from);
	const toIndex = order.indexOf(to);
	if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return undefined;
	if (toIndex === fromIndex + 1) return true;
	if (toIndex === fromIndex - 1) return false;
	return ratio > 0.5;
}

/** Resolves the insertion slot from the pointer's vertical coordinate across project boxes. */
export function resolveProjectDropTarget(
	order: readonly string[],
	rects: readonly ProjectRect[],
	from: string,
	clientY: number,
): ProjectDropTarget | null {
	if (rects.length === 0) return null;
	const first = rects[0]!;
	if (clientY <= first.top) {
		const after = projectDropAfter(order, from, first.key, 0);
		return after === undefined ? null : { key: first.key, after };
	}
	const last = rects[rects.length - 1]!;
	if (clientY >= last.bottom) {
		const after = projectDropAfter(order, from, last.key, 1);
		return after === undefined ? null : { key: last.key, after };
	}
	for (let i = 0; i < rects.length; i += 1) {
		const rect = rects[i]!;
		if (clientY >= rect.top && clientY <= rect.bottom) {
			const height = rect.bottom - rect.top;
			const ratio = height > 0 ? (clientY - rect.top) / height : 0.5;
			const after = projectDropAfter(order, from, rect.key, ratio);
			return after === undefined ? null : { key: rect.key, after };
		}
		const next = rects[i + 1];
		if (next && clientY > rect.bottom && clientY < next.top) {
			// In the margin between two groups, snap to whichever neighbour offers a real move.
			const afterCurrent = projectDropAfter(order, from, rect.key, 1);
			if (afterCurrent === true) return { key: rect.key, after: true };
			const afterNext = projectDropAfter(order, from, next.key, 0);
			if (afterNext === false) return { key: next.key, after: false };
			return null;
		}
	}
	return null;
}

interface PendingDrag {
	key: string;
	pointerId: number;
	startX: number;
	startY: number;
	offsetX: number;
	offsetY: number;
	width: number;
	height: number;
	started: boolean;
}

function readProjectRects(tree: HTMLElement): ProjectRect[] {
	const nodes = tree.querySelectorAll<HTMLElement>("[data-project-key]");
	const rects: ProjectRect[] = [];
	for (const node of nodes) {
		const key = node.dataset.projectKey;
		if (!key) continue;
		const box = node.getBoundingClientRect();
		rects.push({ key, top: box.top, bottom: box.bottom });
	}
	return rects;
}

/** Manages pointer-based drag-to-reorder state and 1:1 ghost positioning for open projects. */
export function useProjectDrag(
	treeRef: RefObject<HTMLDivElement | null>,
	ghostRef: RefObject<HTMLDivElement | null>,
	order: readonly string[],
	onReorder: (from: string, to: string, after?: boolean) => Promise<void> | void,
	disabled: boolean,
): ProjectDrag {
	const enabled = !disabled && order.length > 1;
	const [dragging, setDragging] = useState<string | null>(null);
	const [ghost, setGhost] = useState<ProjectDragGhost | null>(null);
	const [target, setTarget] = useState<ProjectDropTarget | null>(null);
	const pendingRef = useRef<PendingDrag | null>(null);
	const targetRef = useRef<ProjectDropTarget | null>(null);
	const cleanupRef = useRef<(() => void) | null>(null);
	const suppressClickRef = useRef(false);
	const orderRef = useRef(order);
	const reorderRef = useRef(onReorder);
	useEffect(() => {
		orderRef.current = order;
		reorderRef.current = onReorder;
	}, [order, onReorder]);

	const clear = useCallback(() => {
		cleanupRef.current?.();
		cleanupRef.current = null;
		pendingRef.current = null;
		targetRef.current = null;
		setDragging(null);
		setGhost(null);
		setTarget(null);
	}, []);

	// Cancel any in-flight drag when reordering becomes unavailable or the tree unmounts.
	useEffect(() => {
		if (!enabled && pendingRef.current) clear();
	}, [enabled, clear]);
	useEffect(() => () => cleanupRef.current?.(), []);

	const setDropTarget = useCallback((next: ProjectDropTarget | null) => {
		const current = targetRef.current;
		if (current?.key === next?.key && current?.after === next?.after) return;
		targetRef.current = next;
		setTarget(next);
	}, []);

	const onPointerDown = useCallback(
		(event: ReactPointerEvent<HTMLElement>, key: string) => {
			if (!enabled || event.button !== 0) return;
			// Action buttons inside the header must remain ordinary clicks, not drag handles.
			if ((event.target as HTMLElement | null)?.closest(".project-actions")) return;

			cleanupRef.current?.();
			const head = event.currentTarget.getBoundingClientRect();
			const state: PendingDrag = {
				key,
				pointerId: event.pointerId,
				startX: event.clientX,
				startY: event.clientY,
				offsetX: event.clientX - head.left,
				offsetY: event.clientY - head.top,
				width: head.width,
				height: head.height,
				started: false,
			};
			pendingRef.current = state;

			const cleanup = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onCancel);
				window.removeEventListener("keydown", onKeyDown);
			};
			cleanupRef.current = cleanup;

			const finish = (commit: boolean) => {
				const active = pendingRef.current;
				const drop = targetRef.current;
				clear();
				if (!active?.started) return;
				// Suppress the trailing click the browser fires on the toggle button after pointerup.
				suppressClickRef.current = true;
				window.setTimeout(() => {
					suppressClickRef.current = false;
				}, 0);
				if (commit && drop && active.key !== drop.key) {
					void reorderRef.current(active.key, drop.key, drop.after);
				}
			};

			const onMove = (moveEvent: PointerEvent) => {
				const active = pendingRef.current;
				if (!active || moveEvent.pointerId !== active.pointerId) return;
				const x = moveEvent.clientX - active.offsetX;
				const y = moveEvent.clientY - active.offsetY;
				if (!active.started) {
					if (Math.hypot(moveEvent.clientX - active.startX, moveEvent.clientY - active.startY) < DRAG_THRESHOLD_PX) {
						return;
					}
					active.started = true;
					setDragging(active.key);
					setGhost({ key: active.key, width: active.width, height: active.height, x, y });
					window.getSelection?.()?.removeAllRanges();
				} else if (ghostRef.current) {
					// Move the mounted 1:1 ghost directly on the compositor without React re-renders.
					ghostRef.current.style.transform = `translate3d(${x}px, ${y}px, 0)`;
				}
				const tree = treeRef.current;
				if (!tree) return;
				const bounds = tree.getBoundingClientRect();
				if (
					moveEvent.clientX < bounds.left - HORIZONTAL_SLOP_PX ||
					moveEvent.clientX > bounds.right + HORIZONTAL_SLOP_PX
				) {
					setDropTarget(null);
					return;
				}
				if (moveEvent.clientY < bounds.top + AUTOSCROLL_EDGE_PX) {
					tree.scrollTop -= AUTOSCROLL_STEP_PX;
				} else if (moveEvent.clientY > bounds.bottom - AUTOSCROLL_EDGE_PX) {
					tree.scrollTop += AUTOSCROLL_STEP_PX;
				}
				setDropTarget(
					resolveProjectDropTarget(orderRef.current, readProjectRects(tree), active.key, moveEvent.clientY),
				);
			};

			const onUp = (upEvent: PointerEvent) => {
				if (pendingRef.current?.pointerId !== upEvent.pointerId) return;
				finish(true);
			};

			const onCancel = (cancelEvent: PointerEvent) => {
				if (pendingRef.current?.pointerId !== cancelEvent.pointerId) return;
				finish(false);
			};

			const onKeyDown = (keyEvent: KeyboardEvent) => {
				if (keyEvent.key === "Escape") finish(false);
			};

			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onCancel);
			window.addEventListener("keydown", onKeyDown);
		},
		[enabled, treeRef, ghostRef, clear, setDropTarget],
	);

	const consumeSuppressedClick = useCallback(() => {
		if (!suppressClickRef.current) return false;
		suppressClickRef.current = false;
		return true;
	}, []);

	return useMemo<ProjectDrag>(
		() => ({
			enabled,
			dragging: enabled ? dragging : null,
			ghost: enabled ? ghost : null,
			target: enabled ? target : null,
			onPointerDown,
			consumeSuppressedClick,
		}),
		[enabled, dragging, ghost, target, onPointerDown, consumeSuppressedClick],
	);
}
