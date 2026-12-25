import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePiStore } from "../src/renderer/src/app/store";
import { projectListings } from "../src/renderer/src/features/sessions/lib/project-tree";
import { emptyWorkspaceView } from "../src/renderer/src/features/workspace/model";
import type { SessionSummary } from "../src/shared/protocol/types";

function row(cwd: string, id: string): SessionSummary {
	return {
		cwd,
		id,
		path: `acp://codex/${id}`,
		created: "",
		modified: "",
		firstMessage: id,
		messageCount: 2,
	};
}

const a = row("/a", "design");
const b = row("/b", "quota");
const archived = row("/a", "old");
const listSessions = vi.fn(async (cwd: string) => (cwd === a.cwd ? [a] : [b]));

function delayListing() {
	let finish!: (rows: SessionSummary[]) => void;
	const pending = new Promise<SessionSummary[]>((resolve) => (finish = resolve));
	listSessions.mockReturnValueOnce(pending);
	return finish;
}

beforeEach(() => {
	const views = [a, b].map(({ cwd }) => emptyWorkspaceView({ key: cwd, cwd, label: cwd }));
	usePiStore.setState({
		cwd: a.cwd,
		activeWorkspaceKey: a.cwd,
		workspaceOrder: views.map((view) => view.key),
		workspaces: Object.fromEntries(views.map((view) => [view.key, view])),
		sessions: [],
		archivedSessions: [],
		activeSessionKey: "initial",
		activeHarness: "codex",
	});
	vi.stubGlobal("window", {
		pi: {
			listSessions,
			listArchivedSessions: async (cwd: string) => (cwd === a.cwd ? [archived] : []),
			getLiveSessions: async () => [],
			newSession: async (cwd: string) => ({
				status: "ready",
				sessionKey: "fresh",
				sessionPath: "acp://codex/fresh",
				cwd,
				harnessId: "codex",
				transcript: [],
			}),
			getAvailableModels: async () => [],
			getAvailableThinkingLevels: async () => [],
			getSessionStats: async () => null,
		},
	});
});

afterEach(() => vi.unstubAllGlobals());

describe("workspace session refreshes", () => {
	it("routes a late listing and archive to the project that requested them", async () => {
		const finish = delayListing();
		const reading = usePiStore.getState().refreshSessions();
		await usePiStore.getState().newSession({ cwd: b.cwd, harnessId: "codex", force: true });
		finish([a]);
		await reading;

		expect(projectListings(usePiStore.getState())).toMatchObject([
			{ cwd: a.cwd, sessions: [a], archivedSessions: [archived] },
			{ cwd: b.cwd, sessions: [b], archivedSessions: [] },
		]);
	});

	it("protects a newer background listing from a delayed foreground response", async () => {
		const finish = delayListing();
		const reading = usePiStore.getState().refreshSessions();
		await usePiStore.getState().newSession({ cwd: b.cwd, harnessId: "codex", force: true });
		await usePiStore.getState().refreshWorkspaceSessions(a.cwd);
		finish([]);
		await reading;
		expect(projectListings(usePiStore.getState()).map((view) => view.sessions)).toEqual([[a], [b]]);
	});

	it.each([a.cwd, b.cwd])("keeps the newest response for %s when replies arrive out of order", async (key) => {
		const finish = delayListing();
		const reading = usePiStore.getState().refreshWorkspaceSessions(key);
		await usePiStore.getState().refreshWorkspaceSessions(key);
		finish([]);
		await reading;
		expect(projectListings(usePiStore.getState()).find((view) => view.key === key)?.sessions).toEqual([
			key === a.cwd ? a : b,
		]);
	});
});
