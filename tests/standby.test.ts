import { describe, expect, it, vi } from "vitest";
import { watchComposerFocus } from "../src/renderer/src/app/standby";

function page(initial = "body") {
	const events = new EventTarget();
	let active = initial;
	const doc = Object.assign(events, { activeElement: { matches: (selector: string) => selector === active } });
	return {
		doc: doc as unknown as Document,
		focus(selector: string) {
			active = selector;
			doc.dispatchEvent(new Event("focusin"));
		},
	};
}

describe("standby interactions", () => {
	it("wakes only for the message textarea, not other clicks, keys or inputs", () => {
		const { doc, focus } = page();
		const wake = vi.fn();
		const stop = watchComposerFocus(doc, wake);
		doc.dispatchEvent(new Event("pointerdown"));
		doc.dispatchEvent(new Event("keydown"));
		for (const area of [".transcript", ".search-bar input", ".composer button"]) focus(area);
		expect(wake).not.toHaveBeenCalled();
		focus(".composer textarea");
		expect(wake).toHaveBeenCalledOnce();
		stop();
		focus(".composer textarea");
		expect(wake).toHaveBeenCalledOnce();
	});

	it("catches focus that landed before bootstrap returned", () => {
		const { doc } = page(".composer textarea");
		const wake = vi.fn();
		watchComposerFocus(doc, wake)();
		expect(wake).toHaveBeenCalledOnce();
	});
});
