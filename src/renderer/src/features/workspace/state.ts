import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { errorMessage } from "@shared/domain/errors";
import type { GitChange, GitCommit, LiveSession } from "@shared/protocol/types";
import { beginPreviewRead } from "../../app/preview-sequence";
import { adoptOfflineWorkspace } from "../../app/store-lifecycle";
import { t } from "../../i18n";
import { moveWorkspaceOrder, type WorkspaceView } from "./model";
import { mergeWorkspaceList } from "./lib/views";
import { orderedGitChanges } from "./lib/git-tree";

let gitSequence = 0;
let commitFilesSequence = 0;
let reorderSequence = 0;

// A bridge call can fail before it returns a promise. Isolate the two reads
// so a missing log never discards a usable working tree.
async function readGit<T>(read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch {
		return null;
	}
}

/**
 * The columns share one main area, so opening any viewer starts from this: the
 * field its own action sets is the only one left standing.
 */
const NO_VIEWER = {
	previewPath: null,
	diffChange: null,
	diffCommit: null,
	commitFile: null,
	sessionPreview: null,
} as const;

/** Viewer, git status, workspace switching and project trust. */
export function createWorkspaceActions({
	get,
	set,
}: StoreApi): Pick<
	PiStore,
	| "openWorkspaceDialog"
	| "closeWorkspaceDialog"
	| "openPreview"
	| "closePreview"
	| "openDiff"
	| "closeDiff"
	| "openCommit"
	| "closeCommit"
	| "openCommitFile"
	| "closeCommitFile"
	| "refreshGit"
	| "quickCommit"
	| "branchSwitched"
	| "openWorkspace"
	| "focusWorkspace"
	| "closeWorkspace"
	| "reorderWorkspaces"
	| "refreshWorkspaceSessions"
	| "refreshWorkspaceList"
	| "rememberProjectTrust"
	| "dismissTrustNotice"
> {
	return {
		async openWorkspaceDialog() {
			// The dialog itself has no idea which agent is active: it walks the active
			// host through the same browse/resolve calls, so switching environments
			// stays in Settings.
			set({ workspaceDialogOpen: true });
		},

		closeWorkspaceDialog() {
			set({ workspaceDialogOpen: false });
		},

		openPreview(path) {
			// One viewer, never both, and the row is a toggle: clicking the file that
			// is already on screen hands the transcript its place back.
			beginPreviewRead();
			set((prev) => ({ ...NO_VIEWER, previewPath: prev.previewPath === path ? null : path }));
		},

		closePreview() {
			set({ previewPath: null });
		},

		openDiff(change) {
			// Same toggle as the files tree, keyed by path so the row that is already
			// open closes on a second click.
			beginPreviewRead();
			set((prev) => ({ ...NO_VIEWER, diffChange: prev.diffChange?.path === change.path ? null : change }));
		},

		closeDiff() {
			set({ diffChange: null });
		},

		openCommit(commit: GitCommit) {
			// The history is a list of rows like the change tree, so it toggles the same
			// way; the main area can only show one viewer, which is why the other two
			// close here. Selecting also swaps the git tab's tree to the commit's files.
			beginPreviewRead();
			const opening = get().diffCommit?.hash !== commit.hash;
			set((prev) => ({
				...NO_VIEWER,
				diffCommit: prev.diffCommit?.hash === commit.hash ? null : commit,
				commitFiles: null,
				commitFilesFailed: false,
			}));
			if (opening) void loadCommitFiles(commit.hash, get, set);
		},

		closeCommit() {
			set({ diffCommit: null, commitFile: null, commitFiles: null, commitFilesFailed: false });
		},

		openCommitFile(change: GitChange) {
			// Same toggle as the working tree's rows, keyed by path: the file that is
			// already on screen closes on a second click while keeping the commit selected.
			beginPreviewRead();
			set((prev) => ({
				...NO_VIEWER,
				diffCommit: prev.diffCommit,
				commitFile: prev.commitFile?.path === change.path ? null : change,
			}));
		},

		closeCommitFile() {
			set({ commitFile: null });
		},

		async refreshGit() {
			// The project strip mounts before bootstrap has opened a workspace.
			if (!get().cwd) return;
			const request = ++gitSequence;
			const cwd = get().cwd;
			const current = () => request === gitSequence && cwd === get().cwd;
			// Start both reads together, but never hold the change list behind a slow log.
			const history = readGit(() => window.pi.gitLog(cwd));
			const status = await readGit(() => window.pi.gitStatus(cwd));
			if (!current()) return;
			if (!status) {
				set({ gitStatus: null, gitUnavailable: true, gitCommits: [] });
				return;
			}
			set({ gitStatus: status, gitUnavailable: false });
			const commits = await history;
			if (current()) set({ gitCommits: commits ?? [] });
		},

		async quickCommit() {
			// A second click while the model is still writing would spawn another
			// one-shot pi and race the first commit; the disabled button is the
			// visible half of this guard.
			if (get().gitCommitting) return;
			set({ gitCommitting: true });
			let refresh = false;
			try {
				const result = await window.pi.gitQuickCommit(get().cwd);
				if (result.ok) {
					// The commit landed even when the push did not, so the panel always
					// re-reads the tree; the notice says which half happened.
					refresh = true;
					if (result.push.kind === "pushed") get().pushNotice("success", t("git.commitPushed"), result.message);
					else if (result.push.kind === "skipped") {
						get().pushNotice("success", t("git.commitNoRemote"), result.message);
					} else {
						get().pushNotice("warning", t("git.commitPushFailed"), result.push.error);
					}
					return;
				}
				switch (result.reason) {
					case "notARepository":
						get().pushNotice("error", t("git.noRepository"));
						break;
					case "noChanges":
						get().pushNotice("info", t("git.commitNoChanges"));
						refresh = true;
						break;
					case "conflicted":
						get().pushNotice("warning", t("git.commitConflicted"));
						break;
					case "summaryFailed":
						get().pushNotice("error", t("git.commitSummaryFailed"), result.error);
						break;
					case "commitFailed":
						get().pushNotice("error", t("git.commitFailed"), result.error);
						refresh = true;
						break;
				}
			} catch (error) {
				get().pushNotice("error", t("git.commitFailed"), errorMessage(error));
				refresh = true;
			} finally {
				set({ gitCommitting: false });
				if (refresh) void get().refreshGit();
			}
		},

		branchSwitched() {
			// The same signal a settled run sends, plus dropping the viewer: the
			// checkout happened behind the renderer's back, so nothing on screen
			// can be trusted to match the new branch.
			set((prev) => ({
				gitEpoch: prev.gitEpoch + 1,
				previewPath: null,
				diffChange: null,
				diffCommit: null,
				commitFile: null,
				commitFiles: null,
				commitFilesFailed: false,
			}));
		},

		async openWorkspace(cwd) {
			// The dialog closes either way: on failure the error banner is the answer, and
			// a modal on top of it would hide the reason the switch did not happen.
			set({ workspaceDialogOpen: false });
			let list;
			try {
				// Main validates the folder and keeps an already open one in place, so
				// the same call both adds and activates it.
				list = await window.pi.addWorkspace(cwd);
			} catch (error) {
				get().pushNotice("error", t("workspace.openFailed"), errorMessage(error));
				return;
			}
			const merged = mergeWorkspaceList(get().workspaces, list);
			set({ workspaces: merged.views, workspaceOrder: merged.order });
			const key = list.find((entry) => entry.cwd === cwd)?.key;
			if (!key) return;
			// Opening the folder that is already on screen must not restart pi and
			// throw the conversation away.
			if (key === get().activeWorkspaceKey || (!get().activeWorkspaceKey && cwd === get().cwd)) return;
			await get().focusWorkspace(key);
		},

		async focusWorkspace(key) {
			const state = get();
			if (!key || key === state.activeWorkspaceKey) return;
			const target = state.workspaces[key];
			if (!target) return;
			// A folder that was just added has no listing yet, so `sessionToShow` would
			// read an empty one and open a blank session while the folder's newest
			// conversation sat unread on disk. Read the rows first, then decide.
			if (target.sessions.length === 0) await get().refreshWorkspaceSessions(key);
			const view = get().workspaces[key] ?? target;
			if (get().runtimeMissing) {
				adoptOfflineWorkspace({ get, set }, view.cwd);
				void get().refreshSessions();
				void get().refreshGit();
				return;
			}
			// `start` moves the view: its answer saves the workspace being left and
			// restores the target's listing and archive view (see commitOpen).
			// The session is picked first so a live process for this folder is joined
			// instead of a second one being spawned beside it.
			const sessionPath = await sessionToShow(view);
			await get().start({ cwd: view.cwd, ...(sessionPath ? { sessionPath } : {}) });
			// A failed boot keeps the old workspace on screen; only the folder the view
			// actually moved to loads its panels.
			if (get().activeWorkspaceKey !== key) return;
			void get().refreshSessions();
			void get().refreshGit();
		},

		async closeWorkspace(key) {
			const state = get();
			if (state.workspaceOrder.length <= 1) return;
			const index = state.workspaceOrder.indexOf(key);
			if (index < 0) return;
			const fallback = state.workspaceOrder[index + 1] ?? state.workspaceOrder[index - 1];
			if (!fallback) return;
			if (key === state.activeWorkspaceKey) {
				// Move off the folder before it disappears: its listing and archive are
				// gone the moment main drops the registry entry.
				await get().focusWorkspace(fallback);
				if (get().activeWorkspaceKey === key) {
					// The neighbour could not open, so closing now would leave the
					// sidebar pointing at a folder nothing can address.
					get().pushNotice("warning", t("workspace.closeFailed"));
					return;
				}
			}
			const closing = state.workspaces[key]?.cwd;
			let list;
			try {
				list = await window.pi.closeWorkspace(key);
			} catch (error) {
				get().pushNotice("error", t("workspace.closeFailed"), errorMessage(error));
				return;
			}
			const merged = mergeWorkspaceList(get().workspaces, list);
			set({ workspaces: merged.views, workspaceOrder: merged.order });
			// Panes of the folder being closed have nothing left to address: the
			// registry refuses its files and git, and the panel would follow a
			// folder the app no longer opens.
			if (closing) {
				get().forgetSplitPanes(
					get()
						.extraPanes.filter((pane) => pane.cwd === closing)
						.map((pane) => pane.path),
				);
			}
		},

		async reorderWorkspaces(from, to, after) {
			const previous = get().workspaceOrder;
			const next = moveWorkspaceOrder(previous, from, to, after);
			if (next.every((key, index) => key === previous[index])) return;
			const sequence = ++reorderSequence;
			// Move immediately so the rail settles on the drop without waiting for disk I/O.
			set({ workspaceOrder: next });
			if (typeof window.pi.reorderWorkspaces !== "function") return;
			try {
				const list = await window.pi.reorderWorkspaces(next);
				if (sequence !== reorderSequence) return;
				const merged = mergeWorkspaceList(get().workspaces, list);
				set({ workspaces: merged.views, workspaceOrder: merged.order });
			} catch (error) {
				if (sequence === reorderSequence) set({ workspaceOrder: previous });
				get().pushNotice("error", t("workspace.reorderFailed"), errorMessage(error));
			}
		},

		async refreshWorkspaceSessions(key) {
			const state = get();
			const view = state.workspaces[key];
			if (!view) return;
			// The active folder's listing has live sessions to fold in, so it goes
			// through the one refresher that knows about them.
			if (key === state.activeWorkspaceKey) {
				await state.refreshSessions();
				return;
			}
			try {
				const [sessions, archivedSessions] = await Promise.all([
					window.pi.listSessions(view.cwd),
					window.pi.listArchivedSessions
						? window.pi.listArchivedSessions(view.cwd).catch(() => [])
						: Promise.resolve([]),
				]);
				set((current) => {
					const latest = current.workspaces[key];
					// The folder was closed while the answer was in flight.
					if (!latest) return {};
					return {
						workspaces: { ...current.workspaces, [key]: { ...latest, sessions, archivedSessions } },
					};
				});
			} catch {
				// Session listing is advisory; the next switch reads it again.
			}
		},

		async refreshWorkspaceList() {
			if (typeof window.pi.openWorkspaces !== "function") return;
			const state = get();
			try {
				const merged = mergeWorkspaceList(state.workspaces, await window.pi.openWorkspaces());
				set({ workspaces: merged.views, workspaceOrder: merged.order });
				for (const key of merged.order) {
					if (key !== get().activeWorkspaceKey) void get().refreshWorkspaceSessions(key);
				}
			} catch {
				// Advisory: the switch that reported the folder still works.
			}
		},

		async rememberProjectTrust(trusted) {
			const notice = get().trustNotice;
			if (!notice) return;
			// Denying reverses the running process's `--approve` flag, which restarts the
			// project's processes and would cut off a reply and discard its queue.
			if (!trusted && (get().session?.isStreaming || Object.values(get().runningSessions).some(Boolean))) {
				get().pushNotice("warning", t("store.trustBusy"));
				return;
			}
			set({ trustNotice: null });
			await window.pi.setProjectTrust(notice.cwd, trusted);
			if (trusted) {
				get().pushNotice("info", t("store.trustAllowed"));
				return;
			}
			// pi already started with project resources approved, so restart to drop them.
			const sameWorkspace = notice.cwd === get().cwd;
			await get().start({
				cwd: notice.cwd,
				sessionPath: sameWorkspace ? get().activePath : undefined,
				restart: true,
			});
			get().pushNotice("info", t("store.trustDenied"));
		},

		dismissTrustNotice() {
			set({ trustNotice: null });
		},
	};
}

/**
 * Reads the selected commit's changed files into the store, then opens its
 * first file in the display order — a click on a history row answers with the
 * list and the diff of what it starts with, not an empty pane.
 *
 * A commit's tree is immutable, so the list never refreshes with the git epoch;
 * only another selection (or deselection) replaces it.
 */
async function loadCommitFiles(hash: string, get: StoreApi["get"], set: StoreApi["set"]): Promise<void> {
	const request = ++commitFilesSequence;
	try {
		const files = await window.pi.gitCommitFiles(get().cwd, hash);
		if (request !== commitFilesSequence || get().diffCommit?.hash !== hash) return;
		// Main answers `null` outside a repository; a commit that read fine but has
		// no changes (an empty one) simply leaves nothing to select.
		const ordered = files ? orderedGitChanges(files) : [];
		set({
			commitFiles: ordered,
			commitFilesFailed: false,
			commitFile: ordered[0] ?? null,
		});
	} catch {
		if (request !== commitFilesSequence || get().diffCommit?.hash !== hash) return;
		set({ commitFiles: null, commitFilesFailed: true, commitFile: null });
	}
}

/** The session a workspace should show: the one it was showing, or a blank one. */
async function sessionToShow(view: WorkspaceView): Promise<string | undefined> {
	// Older bridges expose only the singular accessor; a folder with no listing
	// yet (just added) still gets its running session joined this way.
	const live: LiveSession[] = window.pi.getLiveSessions
		? await window.pi.getLiveSessions().catch(() => [])
		: await window.pi
				.getLiveSession()
				.then((session) => (session ? [session] : []))
				.catch(() => []);
	const mine = live.filter((session) => session.sessionFile && session.cwd === view.cwd);
	const running = mine.find((session) => session.isStreaming) ?? mine[0];
	if (running?.sessionFile) return running.sessionFile;
	// Only the conversation this window was already showing is reopened. Nothing
	// here falls back to the folder's newest file: a blank session has no path, so
	// that fallback would replace the user's new session with old history every
	// time they came back. A folder entered for the first time opens a blank one,
	// the way a launch does, and its conversations stay one click away in the rail.
	if (view.activePath && view.sessions.some((session) => session.path === view.activePath)) return view.activePath;
	return undefined;
}
