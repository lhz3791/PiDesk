import { describe, expect, it } from "vitest";
import {
	EMPTY_NAVIGATION,
	recordVisit,
	sessionTargets,
	type SessionVisit,
} from "../src/renderer/src/features/sessions/model";
import { emptyWorkspaceView } from "../src/renderer/src/features/workspace/model";
import { formatSessionRef } from "../src/shared/domain/harness";

const a = { workspace: "one", path: "a" };
const b = { workspace: "two", path: "b" };
const c = { workspace: "two", path: "c" };
const d = { workspace: "one", path: "d" };
const browse = (...entries: SessionVisit[]) =>
	entries.reduce((history, entry) => recordVisit(history, entry), EMPTY_NAVIGATION);
const abc = browse(a, b, c);

function listing(...entries: SessionVisit[]) {
	const rows = (key: string) =>
		entries
			.filter((item) => item.workspace === key)
			.map(({ path }) => ({
				id: path,
				path,
				cwd: key,
				created: "",
				modified: "",
				messageCount: 1,
				firstMessage: path,
			}));
	const view = (key: string) => emptyWorkspaceView({ key, cwd: key, label: key }, rows(key));
	return {
		workspaceOrder: ["one", "two"],
		workspaces: { one: view("one"), two: view("two") },
		activeWorkspaceKey: "one",
		sessions: rows("one"),
		archivedSessions: [],
		runningSessions: {},
		finishedSessions: {},
	};
}

const source = listing(a, b, c, d);

describe("titlebar session priorities", () => {
	it.each(["pi", "opencode", "codex"] as const)(
		"drains unread before running and then returns to recent %s sessions",
		(id) => {
			const visit = (entry: SessionVisit) => ({ ...entry, path: formatSessionRef(id, entry.path) });
			const read = visit(a),
				running = visit(b),
				first = visit(c),
				second = visit(d);
			const list = listing(read, running, first, second);
			const busy = { ...list, runningSessions: { [running.path]: true } };
			const history = browse(read);
			const unread = sessionTargets(history, {
				...busy,
				finishedSessions: { [first.path]: true, [second.path]: true },
			});
			expect(unread).toMatchObject({ priority: "unread", back: second, forward: first });
			const afterFirst = recordVisit(history, first);
			expect(sessionTargets(afterFirst, { ...busy, finishedSessions: { [second.path]: true } })).toMatchObject({
				priority: "unread",
				back: second,
				forward: second,
			});
			const afterSecond = recordVisit(afterFirst, second);
			expect(sessionTargets(afterSecond, busy)).toMatchObject({ priority: "running", back: running, forward: running });
			const atRunning = recordVisit(afterSecond, running);
			expect(sessionTargets(atRunning, busy)).toEqual({ priority: "running", back: undefined, forward: undefined });
			expect(sessionTargets(atRunning, list)).toMatchObject({ priority: "read", back: second, forward: undefined });
		},
	);

	it.each(["pi", "opencode", "codex"] as const)(
		"excludes reserved and empty %s sessions from all three priorities",
		(id) => {
			const visit = (entry: SessionVisit) => ({ ...entry, path: formatSessionRef(id, entry.path) });
			const local = visit(a);
			const remote = visit(b);
			const empty = visit(c);
			const real = visit(d);
			const list = listing(local, remote, empty, real);
			list.workspaces.two.blankSessionPath = remote.path;
			const row = list.workspaces.two.sessions.find((item) => item.path === empty.path)!;
			row.messageCount = 0;
			const source = {
				...list,
				blankSessionPath: local.path,
				finishedSessions: { [local.path]: true, [empty.path]: true },
				runningSessions: { [remote.path]: true },
			};
			const history = browse(local, remote, empty, real);
			expect(sessionTargets(history, source)).toEqual({ priority: "read", back: undefined, forward: undefined });
			const blank = recordVisit(history, undefined);
			expect(sessionTargets(blank, source)).toMatchObject({ priority: "read", back: real, forward: real });
			row.messageCount = 1;
			row.firstMessage = " ";
			expect(sessionTargets(history, source).back).toBeUndefined();
			row.firstMessage = "hello";
			expect(sessionTargets(history, source)).toMatchObject({ priority: "unread", back: empty, forward: empty });
		},
	);

	it("stops at both ends of running sessions and immediately picks up a new unread session", () => {
		const busy = { ...source, runningSessions: { a: true, b: true, c: true, d: false } };
		expect(sessionTargets(abc, busy)).toMatchObject({ priority: "running", back: b, forward: undefined });
		expect(sessionTargets(recordVisit(abc, a), busy)).toMatchObject({ back: undefined, forward: b });
		expect(sessionTargets(abc, { ...busy, finishedSessions: { d: true } })).toMatchObject({
			priority: "unread",
			back: d,
			forward: d,
		});
	});

	it("ignores stale marks, archived rows and closed projects before choosing a priority", () => {
		const list = {
			...source,
			workspaceOrder: ["one"],
			sessions: source.sessions.filter((row) => row.path !== "d"),
			archivedSessions: source.sessions.filter((row) => row.path === "d"),
			finishedSessions: { c: true, d: true },
			runningSessions: { missing: true, a: false },
		};
		expect(sessionTargets(abc, list)).toMatchObject({ priority: "read", back: a, forward: a });
		expect(sessionTargets(browse(a), list)).toEqual({ priority: "read", back: undefined, forward: undefined });
	});

	it("keeps a stable read order during arrow switches and honors subsequent manual visits", () => {
		expect(sessionTargets(abc, source)).toMatchObject({ back: b, forward: undefined });
		const atB = recordVisit(abc, b, sessionTargets(abc, source).back);
		expect(sessionTargets(atB, source)).toMatchObject({ back: a, forward: c });
		const atA = recordVisit(atB, a, sessionTargets(atB, source).back);
		expect(sessionTargets(atA, source)).toMatchObject({ back: undefined, forward: b });
		const history = recordVisit(atA, b, sessionTargets(atA, source).forward);
		expect(sessionTargets(history, source)).toMatchObject({ back: a, forward: c });
		expect(recordVisit(history, b)).toBe(history);
		const changed = recordVisit(history, d);
		expect(changed.order).toEqual([c, a, b, d]);
		expect(recordVisit(changed, c).order).toEqual([a, b, d, c]);
		expect(recordVisit(abc, a, b).order).toEqual([b, c, a]);
	});

	it("caps only the read order at ten distinct sessions, counting the current one", () => {
		const entries = Array.from({ length: 12 }, (_, i) => ({ ...a, path: "session-" + i }));
		const list = listing(...entries, a);
		const history = browse(...entries, a, b, a);
		expect(history.order).toEqual([...entries.slice(-8), b, a]);
		expect(sessionTargets(history, list).forward).toBeUndefined();
		const oldest = recordVisit(history, entries[4], entries[4]);
		expect(sessionTargets(oldest, list)).toMatchObject({ back: undefined, forward: entries[5] });

		const marks = Object.fromEntries(entries.map(({ path }) => [path, true]));
		for (const activity of [{ runningSessions: marks }, { finishedSessions: marks }]) {
			const targets = sessionTargets(history, { ...list, ...activity });
			expect(targets.forward).toMatchObject(entries[0]!);
			expect(targets.back).toMatchObject(entries[11]!);
		}
	});

	it("does not add a blank composer or an unvisited historical row to the read order", () => {
		expect(sessionTargets(EMPTY_NAVIGATION, source)).toEqual({ priority: "read", back: undefined, forward: undefined });
		const blank = recordVisit(abc, undefined);
		expect(sessionTargets(blank, source)).toMatchObject({ back: c, forward: a });
		expect(recordVisit(blank, c, c).order).toEqual([a, b, c]);
	});
});
