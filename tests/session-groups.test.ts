/**
 * Family nesting of the session rail.
 *
 * Forks are nested under the session they came from and every family is ordered
 * by its newest member, so one prompt's attempts read as a family in one place.
 */
import { describe, expect, it } from "vitest";

import {
	PROJECT_SESSION_PREVIEW_COUNT,
	sessionFamilyRows,
	splitVisibleRows,
} from "../src/renderer/src/features/sessions/lib/session-groups";
import type { SessionSummary } from "../src/shared/protocol/types";

// Local noon, because the stamps only have to sort the fixtures against each other.
const at = (day: number, hour = 9, month = 4, year = 2024) => new Date(year, month, day, hour, 0, 0).toISOString();

const session = (path: string, modified: string, forkedFrom?: string): SessionSummary => ({
	path,
	id: path,
	cwd: "/w",
	created: modified,
	modified,
	messageCount: 1,
	firstMessage: path,
	...(forkedFrom ? { forkedFrom } : {}),
});

describe("sessionFamilyRows", () => {
	it("nests a fork under its parent and lifts the family to the top", () => {
		const rows = sessionFamilyRows([
			// The fork is today's newest work, the parent is from yesterday.
			session("/child.jsonl", at(1, 10), "/parent.jsonl"),
			session("/parent.jsonl", at(30, 9, 3)),
			session("/alone.jsonl", at(1, 8)),
		]);

		// The family is one unit at the top: parent first, then its fork. The
		// parent's own (older) stamp does not hold the family back, and the
		// unrelated session stays newest-last.
		expect(rows.map((row) => [row.session.path, row.depth])).toEqual([
			["/parent.jsonl", 0],
			["/child.jsonl", 1],
			["/alone.jsonl", 0],
		]);
		expect(rows[1]?.parent?.path).toBe("/parent.jsonl");
	});

	it("nests a fork of a fork, and keeps the newest fork first", () => {
		const rows = sessionFamilyRows([
			session("/third.jsonl", at(1, 11), "/second.jsonl"),
			session("/second.jsonl", at(1, 10), "/first.jsonl"),
			session("/first.jsonl", at(1, 9)),
		]);

		expect(rows.map((row) => [row.session.path, row.depth])).toEqual([
			["/first.jsonl", 0],
			["/second.jsonl", 1],
			["/third.jsonl", 2],
		]);
	});

	it("keeps a fork whose parent is gone as a root", () => {
		const rows = sessionFamilyRows([
			session("/orphan.jsonl", at(1, 10), "/deleted.jsonl"),
			session("/other.jsonl", at(1, 9)),
		]);

		expect(rows.map((row) => [row.session.path, row.depth])).toEqual([
			["/orphan.jsonl", 0],
			["/other.jsonl", 0],
		]);
	});

	it("does not lose sessions whose parent chain loops", () => {
		const rows = sessionFamilyRows([
			session("/a.jsonl", at(1, 10), "/b.jsonl"),
			session("/b.jsonl", at(1, 9), "/a.jsonl"),
		]);

		expect(rows.map((row) => row.session.path).sort()).toEqual(["/a.jsonl", "/b.jsonl"]);
		expect(rows.every((row) => row.depth === 0)).toBe(true);
	});
});

describe("sessionFamilyRows with pins", () => {
	it("moves a pinned family above the recency order, forks staying attached", () => {
		const rows = sessionFamilyRows(
			[
				session("/old.jsonl", at(1, 8)),
				// The pinned parent is the oldest session on the list.
				session("/pinned.jsonl", at(28, 9, 3)),
				session("/fresh.jsonl", at(1, 12), "/pinned.jsonl"),
				session("/newest.jsonl", at(1, 13)),
			],
			["/pinned.jsonl"],
		);

		expect(rows.map((row) => [row.session.path, row.depth])).toEqual([
			["/pinned.jsonl", 0],
			["/fresh.jsonl", 1],
			["/newest.jsonl", 0],
			["/old.jsonl", 0],
		]);
	});

	it("a pin on a fork lifts the parent it hangs under", () => {
		const rows = sessionFamilyRows(
			[
				session("/newest.jsonl", at(1, 13)),
				session("/parent.jsonl", at(20, 9, 3)),
				// Only the fork is pinned, but the family moves as one unit.
				session("/fork.jsonl", at(1, 10), "/parent.jsonl"),
			],
			["/fork.jsonl"],
		);

		expect(rows.map((row) => row.session.path)).toEqual(["/parent.jsonl", "/fork.jsonl", "/newest.jsonl"]);
	});

	it("keeps two pinned families newest-first between themselves", () => {
		const rows = sessionFamilyRows(
			[session("/old-pin.jsonl", at(10)), session("/new-pin.jsonl", at(12))],
			["/old-pin.jsonl", "/new-pin.jsonl"],
		);

		expect(rows.map((row) => row.session.path)).toEqual(["/new-pin.jsonl", "/old-pin.jsonl"]);
	});
});

describe("splitVisibleRows", () => {
	const families = (count: number): string[] => Array.from({ length: count }, (_, index) => `/f${index}.jsonl`);
	const rowsOf = (paths: string[]) => sessionFamilyRows(paths.map((path, index) => session(path, at(20 - index, 9))));

	it("leaves a short list untouched", () => {
		const rows = rowsOf(families(PROJECT_SESSION_PREVIEW_COUNT));
		expect(splitVisibleRows(rows)).toEqual({ rows, hiddenCount: 0 });
	});

	it("folds whole families past the limit and keeps their order", () => {
		const split = splitVisibleRows(rowsOf(families(PROJECT_SESSION_PREVIEW_COUNT + 3)));

		expect(split.rows.map((row) => row.session.path)).toEqual(families(PROJECT_SESSION_PREVIEW_COUNT));
		expect(split.hiddenCount).toBe(3);
	});

	it("a family is never cut mid-way", () => {
		// Five single-session families, then one family with a fork: six families,
		// so the fork's family falls past the limit.
		const rows = [
			...rowsOf(families(PROJECT_SESSION_PREVIEW_COUNT)),
			...sessionFamilyRows([session("/parent.jsonl", at(9, 9)), session("/fork.jsonl", at(9, 10), "/parent.jsonl")]),
		];

		const split = splitVisibleRows(rows);

		// The fork never shows without its parent, and neither shows by default.
		const hidden = split.rows.filter(
			(row) => row.session.path === "/parent.jsonl" || row.session.path === "/fork.jsonl",
		);
		expect(hidden).toEqual([]);
		expect(split.hiddenCount).toBe(2);
	});

	it("the session on screen is never folded away", () => {
		const paths = families(PROJECT_SESSION_PREVIEW_COUNT + 2);
		const rows = rowsOf(paths);

		const split = splitVisibleRows(rows, paths[paths.length - 1]);

		expect(split.rows.some((row) => row.session.path === paths[paths.length - 1])).toBe(true);
		// The kept family travels with its own position, so the order is untouched.
		expect(split.rows.map((row) => row.session.path)).toEqual([
			...paths.slice(0, PROJECT_SESSION_PREVIEW_COUNT),
			paths[paths.length - 1],
		]);
		expect(split.hiddenCount).toBe(1);
	});
});
