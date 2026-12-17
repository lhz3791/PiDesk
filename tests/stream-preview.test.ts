import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { streamPreview } from "../src/renderer/src/features/chat/lib/stream-preview";
import { createStreamingState, type StreamingState } from "../src/renderer/src/features/chat/lib/transcript";

describe("live row paint scheduling", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("publishes the first token immediately, then one latest value per interval", () => {
		const draw = vi.fn();
		const preview = streamPreview(draw);
		const state = createStreamingState();
		preview.update(state);
		preview.update({ ...state, text: "a" });
		expect(draw).toHaveBeenCalledTimes(2);
		for (let n = 1; n <= 100; n++) {
			preview.update({ ...state, text: `a${n}` });
			vi.advanceTimersByTime(10);
		}
		expect(draw).toHaveBeenCalledTimes(12);
		expect(draw.mock.lastCall?.[0].text).toBe("a100");
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([
		["normal", 1, 100],
		["large", 1, 125],
		["normal", 4096, 150],
		["normal", 16384, 200],
		["background", 1, 300],
		["reading", 1, 500],
	] as const)("schedules %s at length %d after %d ms", (mode, length, delay) => {
		const draw = vi.fn();
		const preview = streamPreview(draw);
		preview.cadence(mode);
		const state = { ...createStreamingState(), text: "x".repeat(length) };
		preview.update(state);
		preview.update({ ...state, text: state.text + "a" });
		vi.advanceTimersByTime(delay - 1);
		expect(draw).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		expect(draw).toHaveBeenCalledTimes(2);
	});

	it("flushes pending content on return but not while the window is hidden", () => {
		const draw = vi.fn();
		const preview = streamPreview(draw);
		const state = { ...createStreamingState(), text: "a" };
		preview.update(state);
		preview.cadence("reading");
		preview.update({ ...state, text: "ab" });
		preview.cadence("large");
		expect(draw.mock.lastCall?.[0].text).toBe("ab");
		preview.visibility(true);
		preview.cadence("background");
		preview.update({ ...state, text: "abc" });
		preview.cadence("normal");
		vi.runAllTimers();
		expect(draw).toHaveBeenCalledTimes(2);
		preview.visibility(false);
		expect(draw.mock.lastCall?.[0].text).toBe("abc");
	});

	it("never repaints a tool solely for its argument byte count", () => {
		const draw = vi.fn();
		const preview = streamPreview(draw);
		const base = createStreamingState();
		const tool = (argsChars: number, id = "call-1"): StreamingState => ({
			...base,
			toolCalls: { 0: { id, name: "write", argsChars } },
		});
		for (let n = 0; n < 500; n++) {
			preview.update(tool(n));
			vi.advanceTimersByTime(10);
		}
		expect(draw).toHaveBeenCalledTimes(1);
		preview.update(tool(0, "call-2"));
		vi.advanceTimersByTime(100);
		expect(draw).toHaveBeenCalledTimes(2);
	});

	it("suspends hidden paints, restores the newest snapshot and discards stale tails", () => {
		const draw = vi.fn();
		const preview = streamPreview(draw);
		const base = createStreamingState();
		preview.update({ ...base, thinking: "1" });
		preview.update({ ...base, thinking: "2" });
		preview.visibility(true);
		preview.update({ ...base, thinking: "3" });
		vi.advanceTimersByTime(500);
		expect(draw).toHaveBeenCalledTimes(1);
		preview.visibility(false);
		expect(draw.mock.lastCall?.[0].thinking).toBe("3");
		preview.update({ ...base, thinking: "4" });
		preview.update(null);
		vi.advanceTimersByTime(500);
		expect(draw).toHaveBeenCalledTimes(3);
		expect(draw).toHaveBeenLastCalledWith(null);
	});

	it("switches immediately across turns and cancels trailing work on unmount", () => {
		const draw = vi.fn();
		const preview = streamPreview(draw);
		const first = createStreamingState();
		const second = createStreamingState();
		preview.update({ ...first, text: "first" });
		preview.update({ ...first, text: "obsolete" });
		preview.update({ ...second, text: "second" });
		preview.update({ ...second, text: "cancel" });
		preview.cancel();
		vi.runAllTimers();
		expect(draw).toHaveBeenCalledTimes(2);
		expect(draw.mock.lastCall?.[0].text).toBe("second");
	});
});
