/**
 * Per-workspace state in the renderer.
 *
 * The store mirrors the workspace on screen into flat fields; these helpers are
 * the copy in and out of the map, so the round trip must keep every field a
 * switch is supposed to restore and drop the ones that follow the folder.
 */
import { describe, expect, it } from "vitest";

import type { OpenWorkspace, SessionSummary } from "../src/shared/protocol/types";
import type { PiStore } from "../src/renderer/src/app/store-types";
import { emptyWorkspaceView, keyForCwd, type WorkspaceView } from "../src/renderer/src/features/workspace/model";
import { captureView, fieldsOf, mergeWorkspaceList, viewsOf } from "../src/renderer/src/features/workspace/lib/views";

function open(cwd: string): OpenWorkspace {
	return { key: cwd, cwd, label: cwd.slice(1) };
}

function summary(cwd: string, path: string): SessionSummary {
	return {
		path,
		id: path,
		cwd,
		created: "2024-01-01T00:00:00Z",
		modified: "2024-01-02T00:00:00Z",
		messageCount: 1,
		firstMessage: "hello",
	};
}

/** The flat fields the active workspace owns, with a few non-default values. */
function flat(
	cwd: string,
): Pick<
	PiStore,
	| "sessions"
	| "archivedSessions"
	| "archiveOpen"
	| "selection"
	| "selectionAnchor"
	| "gitStatus"
	| "gitUnavailable"
	| "gitCommits"
	| "gitCommitsHasMore"
	| "blankSessionPath"
> {
	return {
		sessions: [summary(cwd, `${cwd}/s1.jsonl`)],
		archivedSessions: [summary(cwd, `${cwd}/old.jsonl`)],
		archiveOpen: true,
		selection: [`${cwd}/s1.jsonl`],
		selectionAnchor: `${cwd}/s1.jsonl`,
		gitStatus: { root: cwd, branch: "main", changes: [] },
		gitUnavailable: false,
		gitCommits: [],
		gitCommitsHasMore: false,
		blankSessionPath: `${cwd}/blank.jsonl`,
	};
}

describe("workspace views", () => {
	it("round-trips every field a switch restores", () => {
		const fields = flat("/w-a");
		const state = {
			...fields,
			workspaces: { "/w-a": emptyWorkspaceView(open("/w-a")) },
			activeWorkspaceKey: "/w-a",
			activePath: "/w-a/s1.jsonl",
		} as unknown as PiStore;

		const captured = captureView(state);
		expect(captured).toMatchObject({ ...fields, activePath: "/w-a/s1.jsonl" });
		expect(fieldsOf(captured!)).toEqual(fields);
	});

	it("captures nothing when no view owns the screen", () => {
		expect(captureView({ ...flat("/w-a"), workspaces: {}, activeWorkspaceKey: "/w-a" } as unknown as PiStore)).toBe(
			undefined,
		);
	});

	it("builds the map from a bootstrap with the active folder's listing", () => {
		const sessions = [summary("/w-a", "/w-a/s1.jsonl")];
		const views = viewsOf([open("/w-a"), open("/w-b")], "/w-a", sessions, []);

		expect(Object.keys(views)).toEqual(["/w-a", "/w-b"]);
		expect(views["/w-a"]?.sessions).toEqual(sessions);
		// A background folder starts empty; its own listing is read separately.
		expect(views["/w-b"]?.sessions).toEqual([]);
	});

	it("merges a registry listing without losing a survivor's state", () => {
		const view: WorkspaceView = {
			...emptyWorkspaceView({ key: "/w-a", cwd: "/w-a", label: "old-label" }),
			sessions: [summary("/w-a", "/w-a/s1.jsonl")],
			activePath: "/w-a/s1.jsonl",
		};

		const merged = mergeWorkspaceList({ "/w-a": view, "/w-gone": emptyWorkspaceView(open("/w-gone")) }, [
			open("/w-a"),
			open("/w-b"),
		]);

		expect(merged.order).toEqual(["/w-a", "/w-b"]);
		// The state survives; the label follows the registry, which relabels folders
		// that share a basename when the second one opens.
		expect(merged.views["/w-a"]).toMatchObject({
			sessions: view.sessions,
			activePath: "/w-a/s1.jsonl",
			label: "w-a",
		});
		expect(merged.views["/w-b"]?.sessions).toEqual([]);
		expect(merged.views["/w-gone"]).toBeUndefined();
	});

	it("finds the folder a path names", () => {
		const views = {
			"/w-a": { ...emptyWorkspaceView(open("/w-a")), sessions: [] },
			"/w-b": { ...emptyWorkspaceView(open("/w-b")), sessions: [summary("/w-b", "/w-b/s1.jsonl")] },
		};

		expect(keyForCwd(views, "/w-b")).toBe("/w-b");
		expect(keyForCwd(views, "/w-x")).toBeUndefined();
	});
});
