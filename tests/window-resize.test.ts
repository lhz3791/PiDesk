/**
 * Window-resize guard.
 *
 * A frameless window's edges are native resize borders, and scrollbars sit next
 * to them. While a scrollbar is visible the renderer disables that resize logic
 * so a press meant for the thumb scrolls instead of stretching the window.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createResizeGuard } from "../src/renderer/src/shared/lib/window-resize";

const source = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("createResizeGuard", () => {
	it("disables the window resize border only while a hold is active", () => {
		const calls: boolean[] = [];
		const hold = createResizeGuard((resizable) => calls.push(resizable));
		const first = hold();
		const second = hold();
		// The first hold turns resizing off; the second changes nothing.
		expect(calls).toEqual([false]);
		first();
		// One hold remains, so resizing must stay off.
		expect(calls).toEqual([false]);
		second();
		expect(calls).toEqual([false, true]);
	});

	it("restores resizing only after the last hold releases", () => {
		const calls: boolean[] = [];
		const hold = createResizeGuard((resizable) => calls.push(resizable));
		const first = hold();
		const second = hold();
		second();
		expect(calls).toEqual([false]);
		first();
		expect(calls).toEqual([false, true]);
		const third = hold();
		expect(calls).toEqual([false, true, false]);
		third();
	});

	it("ignores a duplicate release", () => {
		const calls: boolean[] = [];
		const hold = createResizeGuard((resizable) => calls.push(resizable));
		const first = hold();
		const second = hold();
		first();
		first();
		expect(calls).toEqual([false]);
		second();
		expect(calls).toEqual([false, true]);
	});

	it("still releases when the transport rejects", async () => {
		let holds = 0;
		const hold = createResizeGuard(() => {
			holds += 1;
			return Promise.reject(new Error("window is gone"));
		});
		const release = hold();
		release();
		await Promise.resolve();
		expect(holds).toBe(2);
	});
});

describe("scrollbar reveals guard the window", () => {
	const reveal = source("../src/renderer/src/shared/lib/scroll-reveal.ts");
	const scrollbar = source("../src/renderer/src/features/chat/components/TranscriptScrollbar.tsx");

	it("holds the guard for the whole reveal window", () => {
		expect(reveal).toContain("holdWindowResize()");
		// The hold is taken when the class is added and released with it.
		const body = reveal.slice(reveal.indexOf("function reveal"), reveal.indexOf("/**\n * Keeps a container"));
		expect(body.indexOf("holdWindowResize()")).toBeLessThan(body.indexOf("SCROLLBAR_REVEAL_MS"));
		expect(body).toMatch(/resizeHolds\.get\(element\)\?\.\(\)/);
	});

	it("releases the guard when the renderer unloads", () => {
		const guard = source("../src/renderer/src/shared/lib/window-resize.ts");
		expect(guard).toContain('addEventListener("pagehide"');
		expect(guard).toContain("setWindowResizable(true)");
	});

	it("covers the custom transcript thumb's hover and drag", () => {
		expect(scrollbar).toContain("holdWindowResize()");
		expect(scrollbar).toContain('thumb.addEventListener("pointerenter"');
		expect(scrollbar).toContain('thumb.addEventListener("pointerleave"');
		expect(scrollbar).toMatch(/dragRelease = holdWindowResize\(\)/);
		// Release after `revealScrollbar`, so the reveal takes over without a gap.
		const end = scrollbar.slice(scrollbar.indexOf("const onEnd ="), scrollbar.indexOf("thumb.addEventListener"));
		expect(end.indexOf("revealScrollbar(element)")).toBeLessThan(end.indexOf("dragRelease?.()"));
	});

	it("routes the toggle through the Tauri window API", () => {
		const bridge = source("../src/renderer/src/app/bridge-tauri.ts");
		expect(bridge).toContain("tauriWindow()?.setResizable(resizable)");
		expect(bridge).toContain("setResizable(resizable: boolean)");
		expect(source("../src/shared/protocol/ipc.ts")).not.toContain("app:set-window-resizable");
	});

	it("grants the Tauri window permission to toggle resizability", () => {
		const capability = source("../src-tauri/capabilities/titlebar.json");
		expect(capability).toContain("core:window:allow-set-resizable");
		expect(source("../src/renderer/src/app/bridge-tauri.ts")).toContain("setResizable(resizable: boolean)");
	});
});
