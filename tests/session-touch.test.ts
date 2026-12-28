import { afterEach, describe, expect, it, vi } from "vitest";

import { trackSessionTouch } from "../src/renderer/src/features/split/lib/session-touch";

function touch(type: string, timeStamp: number, clientY: number, cancelable = true) {
	const finger = { identifier: 1, clientX: 120, clientY };
	const event = new Event(type, { cancelable });
	Object.defineProperty(event, "timeStamp", { value: timeStamp });
	return Object.assign(event, {
		touches: type === "touchend" ? [] : [finger],
		changedTouches: [finger],
	}) as unknown as TouchEvent;
}

function gesture() {
	const surface = new EventTarget();
	vi.stubGlobal("window", surface);
	const reveal = vi.fn();
	const setOver = vi.fn();
	const drop = vi.fn();
	trackSessionTouch(touch("touchstart", 0, 200), {
		reveal,
		setOver,
		drop,
		bounds: () => ({ left: 0, right: 390, top: 80, bottom: 800 }),
	});
	const send = (type: string, ms: number, y = 260, cancelable = true) => {
		const event = touch(type, ms, y, cancelable);
		surface.dispatchEvent(event);
		return event.defaultPrevented;
	};
	return { reveal, setOver, drop, send };
}

afterEach(() => vi.unstubAllGlobals());

describe("session drawer touch drag", () => {
	it("reveals the transcript once and opens the pane only on release inside it", () => {
		const { reveal, setOver, drop, send } = gesture();
		expect(send("touchmove", 100, 202)).toBe(false);
		expect(reveal).not.toHaveBeenCalled();
		expect(send("touchmove", 450)).toBe(true);
		expect(setOver).toHaveBeenLastCalledWith(true);
		send("touchmove", 500, 30);
		expect(setOver).toHaveBeenLastCalledWith(false);
		expect(reveal).toHaveBeenCalledOnce();
		expect(drop).not.toHaveBeenCalled();
		expect(send("touchend", 550)).toBe(true);
		expect(send("touchend", 600)).toBe(false);
		expect(drop).toHaveBeenCalledOnce();
	});

	it("keeps tracking after Android tries a native drag and sends non-cancelable moves", () => {
		const { reveal, send, drop, setOver } = gesture();
		expect(send("dragstart", 500)).toBe(true);
		send("dragend", 500);
		expect(send("contextmenu", 510)).toBe(true);
		expect(send("touchmove", 660, 300, false)).toBe(false);
		expect(reveal).toHaveBeenCalledOnce();
		expect(setOver).toHaveBeenLastCalledWith(true);
		send("touchend", 800, 330, false);
		expect(drop).toHaveBeenCalledOnce();
		expect(send("dragstart", 900)).toBe(false);
		expect(send("contextmenu", 920)).toBe(false);
	});

	it.each(["touchend", "touchcancel", "touchstart", "blur"])("does not split after %s outside the target", (type) => {
		const { send, drop, setOver } = gesture();
		send("touchmove", 450);
		send(type, 500, 30);
		send("touchend", 600);
		expect(setOver).toHaveBeenLastCalledWith(false);
		expect(drop).not.toHaveBeenCalled();
	});

	it("leaves taps and scrolling alone even during a long swipe", () => {
		const tap = gesture();
		expect(tap.send("touchend", 100, 200)).toBe(false);
		expect(tap.reveal).not.toHaveBeenCalled();
		const swipe = gesture();
		expect(swipe.send("touchmove", 60)).toBe(false);
		expect(swipe.send("touchmove", 500, 360)).toBe(false);
		swipe.send("touchend", 550);
		expect(swipe.reveal).not.toHaveBeenCalled();
		expect(swipe.drop).not.toHaveBeenCalled();
	});
});
