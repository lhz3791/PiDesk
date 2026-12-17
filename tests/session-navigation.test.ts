import { describe, expect, it } from "vitest";
import { adjacentVisit, EMPTY_NAVIGATION, recordVisit } from "../src/renderer/src/features/sessions/model";

const a = { workspace: "one", path: "a" };
const b = { workspace: "two", path: "b" };
const c = { workspace: "two", path: "c" };
const abc = recordVisit(recordVisit(recordVisit(EMPTY_NAVIGATION, a), b), c);
const all = () => true;

describe("titlebar session navigation", () => {
	it("moves across projects and retains the forward branch on a history jump", () => {
		const previous = adjacentVisit(abc, -1, all);
		expect(previous).toBe(b);
		const atB = recordVisit(abc, { ...b }, previous);
		expect(adjacentVisit(atB, -1, all)).toBe(a);
		expect(adjacentVisit(atB, 1, all)).toBe(c);
		expect(recordVisit(atB, b)).toBe(atB);
	});
	it("drops the forward branch on a new visit and ignores unavailable sessions", () => {
		const atA = recordVisit(
			abc,
			a,
			adjacentVisit(abc, -1, (item) => item.workspace === "one"),
		);
		expect(adjacentVisit(atA, 1, (item) => item.path !== "b")).toBe(c);
		const changed = recordVisit(atA, { workspace: "one", path: "another" });
		expect(adjacentVisit(changed, 1, all)).toBeUndefined();
		expect(adjacentVisit(changed, -1, all)).toBe(a);
	});
	it("does not turn a superseding session open into a history jump", () => {
		const changed = recordVisit(abc, a, b);
		expect(adjacentVisit(changed, -1, all)).toBe(c);
		expect(adjacentVisit(changed, 1, all)).toBeUndefined();
	});
});
