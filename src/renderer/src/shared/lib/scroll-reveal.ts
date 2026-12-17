/**
 * Scrollbar reveal rules.
 *
 * Chromium paints a container's scrollbar thumb for as long as the container
 * overflows, so the transcript carried a thumb - and kept twitching it - while
 * output streamed in, although reading along is not scrolling. The thumb is now
 * transparent until the user scrolls that container: a wheel, a touch move, a
 * scrolling key, or a press in its right-hand gutter reveals it for a moment.
 * Scroll events alone never reveal anything, because the app scrolls the
 * transcript itself to follow output and those scrolls are not user intent.
 */
import { isScrollbarPress } from "./stick-to-bottom";
import { holdWindowResize } from "./window-resize";

/** How long the thumb stays painted after the last gesture. */
export const SCROLLBAR_REVEAL_MS = 800;

/** Class that paints the thumb; the rules live in styles.css. */
export const SCROLLING_CLASS = "is-scrolling";

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Spacebar"]);

/** Whether a key press scrolls the container that owns the focus. */
export function isScrollGestureKey(
	key: string,
	modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean },
): boolean {
	// Ctrl+End, Cmd+Down and friends are shortcuts, not scrolling.
	if (modifiers.altKey || modifiers.ctrlKey || modifiers.metaKey) return false;
	return SCROLL_KEYS.has(key);
}

function isScrollContainer(element: HTMLElement): boolean {
	// A one-pixel slack absorbs fractional layout sizes.
	if (element.scrollHeight <= element.clientHeight + 1) return false;
	const { overflowY } = getComputedStyle(element);
	return overflowY === "auto" || overflowY === "scroll";
}

/** Nearest ancestor (the node itself included) that scrolls vertically. */
function scrollContainerFrom(node: EventTarget | null): HTMLElement | null {
	let element: Element | null = node instanceof Element ? node : null;
	while (element) {
		if (element instanceof HTMLElement && isScrollContainer(element)) return element;
		element = element.parentElement;
	}
	return null;
}

const hideTimers = new WeakMap<HTMLElement, number>();
const lastRevealedAt = new WeakMap<HTMLElement, number>();
const resizeHolds = new WeakMap<HTMLElement, () => void>();
const REVEAL_THROTTLE_MS = 100;

function reveal(element: HTMLElement): void {
	const now = Date.now();
	// Re-adding the same class wakes the rail's MutationObserver on each wheel tick,
	// and resetting the timeout at 60-120 Hz wastes main-thread time during scrolling.
	const pending = hideTimers.get(element);
	if (pending === undefined) {
		element.classList.add(SCROLLING_CLASS);
		// The thumb is on screen now, so a press near the window edge is meant for
		// it; keep the native resize border out of the way until the reveal hides.
		if (!resizeHolds.has(element)) resizeHolds.set(element, holdWindowResize());
	} else {
		const previous = lastRevealedAt.get(element) ?? 0;
		if (now - previous < REVEAL_THROTTLE_MS) return;
		window.clearTimeout(pending);
	}
	lastRevealedAt.set(element, now);
	hideTimers.set(
		element,
		window.setTimeout(() => {
			hideTimers.delete(element);
			lastRevealedAt.delete(element);
			element.classList.remove(SCROLLING_CLASS);
			resizeHolds.get(element)?.();
			resizeHolds.delete(element);
		}, SCROLLBAR_REVEAL_MS),
	);
}

/**
 * Keeps a container's thumb painted for the reveal window after a gesture.
 *
 * The transcript's custom bar sits outside its scroller, so the listeners below
 * never see its presses; it calls this itself to share the same reveal timing.
 */
export function revealScrollbar(element: HTMLElement): void {
	reveal(element);
}

/**
 * Installs the gesture listeners that reveal scrollbars, app-wide. Listeners sit
 * on `window` in the capture phase so a gesture deep inside a panel still finds
 * the container it scrolls, and they are passive: revealing never fights the
 * scroll itself.
 */
export function installScrollbarReveal(): () => void {
	let dragging: HTMLElement | null = null;
	// Cache the last wheel/touch scroller so high-frequency gestures over the same
	// subtree avoid walking ancestors and calling getComputedStyle on every tick.
	let cachedTarget: EventTarget | null = null;
	let cachedContainer: HTMLElement | null = null;
	const resolveContainer = (target: EventTarget | null): HTMLElement | null => {
		if (
			cachedContainer &&
			cachedContainer.isConnected &&
			(target === cachedTarget || (target instanceof Node && cachedContainer.contains(target))) &&
			hideTimers.has(cachedContainer)
		) {
			cachedTarget = target;
			return cachedContainer;
		}
		const container = scrollContainerFrom(target);
		cachedTarget = target;
		cachedContainer = container;
		return container;
	};
	const passive = { capture: true, passive: true } as const;
	const capture = { capture: true } as const;

	const onWheel = (event: WheelEvent) => {
		const container = resolveContainer(event.target);
		if (container) reveal(container);
	};

	const onTouchMove = (event: TouchEvent) => {
		const container = resolveContainer(event.target);
		if (container) reveal(container);
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (!isScrollGestureKey(event.key, event)) return;
		const container = scrollContainerFrom(event.target);
		if (container) reveal(container);
	};

	const onPointerDown = (event: PointerEvent) => {
		const container = scrollContainerFrom(event.target);
		if (!container) return;
		if (!isScrollbarPress(event.clientX, container.getBoundingClientRect().right)) return;
		// Pressing the gutter (thumb or track) is the one gesture whose thumb has
		// to stay up while it lasts, however long the drag takes.
		dragging = container;
		reveal(container);
	};

	const onPointerMove = () => {
		if (dragging) reveal(dragging);
	};

	const onScroll = (event: Event) => {
		// Only a live gutter drag extends the thumb here; a scroll event on its own
		// (the transcript following streamed output) reveals nothing.
		if (dragging && event.target === dragging) reveal(dragging);
	};

	const endDrag = () => {
		dragging = null;
	};

	window.addEventListener("wheel", onWheel, passive);
	window.addEventListener("touchmove", onTouchMove, passive);
	window.addEventListener("keydown", onKeyDown, capture);
	window.addEventListener("pointerdown", onPointerDown, capture);
	window.addEventListener("pointermove", onPointerMove, passive);
	window.addEventListener("scroll", onScroll, passive);
	window.addEventListener("pointerup", endDrag, capture);
	window.addEventListener("pointercancel", endDrag, capture);
	return () => {
		window.removeEventListener("wheel", onWheel, capture);
		window.removeEventListener("touchmove", onTouchMove, capture);
		window.removeEventListener("keydown", onKeyDown, capture);
		window.removeEventListener("pointerdown", onPointerDown, capture);
		window.removeEventListener("pointermove", onPointerMove, capture);
		window.removeEventListener("scroll", onScroll, capture);
		window.removeEventListener("pointerup", endDrag, capture);
		window.removeEventListener("pointercancel", endDrag, capture);
	};
}
