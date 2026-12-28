import { createElement, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStickToBottom } from "../src/renderer/src/features/chat/lib/use-stick-to-bottom";

// Run the hook's real event handlers against a scroll container with controlled
// layout. Server rendering supplies React's refs without needing a browser DOM.
const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock("react", async (load) => ({
	...(await load<typeof import("react")>()),
	useEffect: (effect: EffectCallback) => effects.push(effect),
}));

function mount() {
	const element = new (class extends EventTarget {
		clientHeight = 400;
		scrollHeight = 1000;
		private top = 600;
		get scrollTop() {
			return this.top;
		}
		set scrollTop(value: number) {
			this.top = Math.min(value, this.scrollHeight - this.clientHeight);
		}
	})();
	const frames = new Map<number, () => void>();
	let id = 0;
	let resize!: () => void;
	vi.stubGlobal("window", new EventTarget());
	vi.stubGlobal("document", new EventTarget());
	vi.stubGlobal("requestAnimationFrame", (fn: () => void) => {
		frames.set(++id, fn);
		return id;
	});
	vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: () => void) {
				resize = callback;
			}
			observe() {}
			disconnect() {}
		},
	);
	function Probe() {
		const { ref } = useStickToBottom([]);
		ref.current = element as unknown as HTMLElement;
		return null;
	}
	renderToStaticMarkup(createElement(Probe));
	const cleanup = effects.splice(0).map((run) => run());
	const touch = (type: string, y?: number) =>
		element.dispatchEvent(Object.assign(new Event(type), { touches: y === undefined ? [] : [{ clientY: y }] }));
	const scroll = (top: number) => {
		element.scrollTop = top;
		element.dispatchEvent(new Event("scroll"));
		for (const [key, run] of [...frames]) {
			frames.delete(key);
			run();
		}
	};
	const grow = () => {
		element.scrollHeight += 60;
		resize();
		return element.scrollTop;
	};
	return { touch, scroll, grow, unmount: () => cleanup.forEach((dispose) => dispose?.()) };
}

afterEach(() => vi.unstubAllGlobals());

describe("transcript touch scrolling", () => {
	it.each(["touchend", "touchcancel"])("keeps history in place during updates and after %s", (end) => {
		const { touch, scroll, grow, unmount } = mount();
		touch("touchstart", 100);
		touch("touchmove", 104);
		// Both the initial follow frame and the near-bottom measurement run here.
		scroll(596);
		expect(grow()).toBe(596);
		scroll(420);
		expect(grow()).toBe(420);
		touch(end);
		expect(grow()).toBe(420);
		// Native momentum can reach the bottom after the last touch event.
		scroll(780);
		expect(grow()).toBe(840);
		unmount();
	});

	it("holds the position on contact and catches up after a tap or horizontal move", () => {
		const { touch, grow, unmount } = mount();
		touch("touchstart", 150);
		expect(grow()).toBe(600);
		touch("touchmove", 150);
		expect(grow()).toBe(600);
		touch("touchend");
		expect(grow()).toBe(780);
		unmount();
	});
});
