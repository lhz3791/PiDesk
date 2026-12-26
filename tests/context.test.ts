import { describe, expect, it, vi } from "vitest";

import { contextArcPath, contextTone, formatContextTokens } from "../src/renderer/src/features/status/lib/context";
import { rotateContextRing } from "../src/renderer/src/features/status/lib/use-context-ring";

describe("context pressure", () => {
	it("warns at 70% and turns critical at 90%", () => {
		expect(contextTone(1)).toBeUndefined();
		expect(contextTone(69.9)).toBeUndefined();
		expect(contextTone(70)).toBe("warn");
		expect(contextTone(89.9)).toBe("warn");
		expect(contextTone(90)).toBe("danger");
		expect(contextTone(100)).toBe("danger");
	});

	it("leaves an unknown usage uncoloured", () => {
		// pi cannot measure the window until an assistant has replied after compaction.
		expect(contextTone(null)).toBeUndefined();
		expect(contextTone(Number.NaN)).toBeUndefined();
	});
});

describe("context ring path", () => {
	it("always starts at twelve o'clock and sweeps clockwise", () => {
		expect(contextArcPath(25)).toMatch(/^M 8 1\.6 A 6\.4 6\.4 0 0 1 /);
		expect(contextArcPath(0.5)).toMatch(/^M 8 1\.6 A 6\.4 6\.4 0 0 1 /);
	});

	it("ends the arc where the share ends", () => {
		// 25% is three o'clock, 50% six o'clock, 75% nine o'clock in a 16-unit box.
		expect(contextArcPath(25)).toBe("M 8 1.6 A 6.4 6.4 0 0 1 14.4 8");
		expect(contextArcPath(50)).toBe("M 8 1.6 A 6.4 6.4 0 0 1 8 14.4");
		expect(contextArcPath(75)).toBe("M 8 1.6 A 6.4 6.4 0 1 1 1.6 8");
	});

	it("closes a full ring with two half arcs", () => {
		// One arc command cannot return to its start, so 100% needs a second one.
		expect(contextArcPath(100)).toBe("M 8 1.6 A 6.4 6.4 0 0 1 8 14.4 A 6.4 6.4 0 0 1 8 1.6");
		expect(contextArcPath(140)).toBe(contextArcPath(100));
	});

	it("draws nothing for an unknown or empty reading", () => {
		expect(contextArcPath(null)).toBe("");
		expect(contextArcPath(0)).toBe("");
		expect(contextArcPath(-3)).toBe("");
		expect(contextArcPath(Number.NaN)).toBe("");
	});
});

describe("context ring rotation", () => {
	it("resumes a second compaction at the interrupted angle and spins full turns from there", () => {
		let progress: number | null = 0.5;
		const cancel = vi.fn();
		const animate = vi.fn(
			() =>
				({
					effect: { getComputedTiming: () => ({ progress }) },
					cancel,
				}) as unknown as Animation,
		);
		const path = { animate };

		const spin = rotateContextRing(path, 0, true);
		const settle = rotateContextRing(path, spin(), false);
		// Halfway through the coast from 180 to 360 degrees, start again.
		const restart = rotateContextRing(path, settle(), true);
		expect(animate).toHaveBeenLastCalledWith(
			[{ transform: "rotate(0.75turn)" }, { transform: "rotate(1.75turn)" }],
			expect.objectContaining({ iterations: Infinity, easing: "linear" }),
		);
		const finish = rotateContextRing(path, restart(), false);
		expect(animate).toHaveBeenLastCalledWith(
			[{ transform: "rotate(0.25turn)" }, { transform: "rotate(1turn)" }],
			expect.not.objectContaining({ iterations: Infinity }),
		);
		progress = null;
		expect(finish()).toBe(0);
		expect(cancel).toHaveBeenCalledTimes(4);
	});
});

describe("formatting context tokens", () => {
	it("rounds to the order of magnitude the reader needs", () => {
		expect(formatContextTokens(820)).toBe("820");
		expect(formatContextTokens(49_600)).toBe("50k");
		expect(formatContextTokens(256_000)).toBe("256k");
		expect(formatContextTokens(1_048_576)).toBe("1.0M");
	});

	it("never prints a negative or broken count", () => {
		expect(formatContextTokens(0)).toBe("0");
		expect(formatContextTokens(-10)).toBe("0");
		expect(formatContextTokens(Number.NaN)).toBe("0");
	});
});
