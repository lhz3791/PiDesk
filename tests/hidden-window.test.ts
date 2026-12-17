import { afterEach, describe, expect, it, vi } from "vitest";
import { usePiStore } from "../src/renderer/src/app/store";
import { captureSession, forgetAllSessions, snapshotFor } from "../src/renderer/src/features/chat/buffers";
import { watchHiddenWindow } from "../src/renderer/src/features/chat/hidden-window";
import { RenderCache } from "../src/renderer/src/shared/lib/render-cache";

class Page extends EventTarget {
	hidden = false;
	show(visible: boolean) {
		this.hidden = !visible;
		this.dispatchEvent(new Event("visibilitychange"));
	}
}

afterEach(() => {
	vi.useRealTimers();
	forgetAllSessions();
});

describe("hidden WebView cleanup", () => {
	it("ignores a quick switch, runs once per sustained hide and cancels on unmount", () => {
		vi.useFakeTimers();
		const page = new Page();
		const release = vi.fn();
		const stop = watchHiddenWindow(page, release);
		page.show(false);
		vi.advanceTimersByTime(29_999);
		page.show(true);
		vi.advanceTimersByTime(60_000);
		expect(release).not.toHaveBeenCalled();
		page.show(false);
		vi.advanceTimersByTime(90_000);
		expect(release).toHaveBeenCalledTimes(1);
		page.show(true);
		page.show(false);
		stop();
		vi.advanceTimersByTime(90_000);
		expect(release).toHaveBeenCalledTimes(1);
	});

	it("releases only recoverable idle views, never the current, queued or running ones", () => {
		vi.useFakeTimers();
		const page = new Page();
		page.hidden = true;
		for (const key of ["idle", "running", "queued", "active"]) {
			usePiStore.setState({
				activeSessionKey: key,
				activePath: `/${key}.jsonl`,
				runningSessions: { "/running.jsonl": true },
				queue: { steering: [], followUp: key === "queued" ? ["later"] : [] },
			});
			captureSession(key);
		}
		const stop = watchHiddenWindow(page);
		expect(snapshotFor("idle")).toBeDefined();
		vi.advanceTimersByTime(30_000);
		expect(snapshotFor("idle")).toBeUndefined();
		for (const key of ["running", "queued", "active"]) expect(snapshotFor(key)).toBeDefined();
		stop();
	});

	it("resets the render budget as well as dropping the old entries", () => {
		const cache = new RenderCache<string>(5, 100);
		cache.put("a", "a", 50);
		cache.clear();
		cache.put("b", "b", 50);
		cache.put("c", "c", 50);
		expect(cache.get("a")).toBeUndefined();
		expect(cache.get("b")).toBe("b");
		expect(cache.get("c")).toBe("c");
	});
});
