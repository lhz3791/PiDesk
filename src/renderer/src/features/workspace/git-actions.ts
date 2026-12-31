import type { StoreApi } from "../../app/store-api";
import type { PiStore } from "../../app/store-types";
import { errorMessage } from "@shared/domain/errors";
import { absolutePathOf } from "../../shared/lib/path";
import { t } from "../../i18n";
import { appendCommitPage, GIT_LOG_PAGE_SIZE, mergeInitialCommitPage } from "./lib/git-log";

let gitSequence = 0;
let loadingMoreCommits = false;

// A bridge call can fail before it returns a promise. Isolate the two reads
// so a missing log never discards a usable working tree.
async function readGit<T>(read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch {
		return null;
	}
}

/** Native Git status, paged commit history and working-tree operations. */
export function createGitActions({
	get,
	set,
}: StoreApi): Pick<
	PiStore,
	| "refreshGit"
	| "loadMoreCommits"
	| "commitChanges"
	| "pushChanges"
	| "stageChange"
	| "unstageChange"
	| "discardChange"
	| "notifyFileSaved"
> {
	return {
		async refreshGit() {
			// The project strip mounts before bootstrap has opened a workspace.
			if (!get().cwd) return;
			const request = ++gitSequence;
			const cwd = get().cwd;
			const current = () => request === gitSequence && cwd === get().cwd;
			// Start both reads together, but never hold the change list behind a slow log.
			const history = readGit(() => window.pi.gitLog(cwd, { query: "", offset: 0, limit: GIT_LOG_PAGE_SIZE + 1 }));
			const status = await readGit(() => window.pi.gitStatus(cwd));
			if (!current()) return;
			if (!status) {
				set({ gitStatus: null, gitUnavailable: true, gitCommits: [], gitCommitsHasMore: false });
				return;
			}
			set({ gitStatus: status, gitUnavailable: false });
			const commits = await history;
			if (!current()) return;
			const next = mergeInitialCommitPage(get().gitCommits, get().gitCommitsHasMore, commits);
			set({ gitCommits: next.commits, gitCommitsHasMore: next.hasMore });
		},

		async loadMoreCommits() {
			const state = get();
			if (!state.cwd || !state.gitCommitsHasMore || loadingMoreCommits) return true;
			loadingMoreCommits = true;
			const cwd = state.cwd;
			const seq = gitSequence;
			const head = state.gitCommits[0]?.hash;
			const offset = state.gitCommits.length;
			try {
				const page = await readGit(() => window.pi.gitLog(cwd, { query: "", offset, limit: GIT_LOG_PAGE_SIZE + 1 }));
				if (!page) return false;
				if (cwd !== get().cwd || seq !== gitSequence || head !== get().gitCommits[0]?.hash) return true;
				const next = appendCommitPage(get().gitCommits, page);
				set({ gitCommits: next.commits, gitCommitsHasMore: next.hasMore });
				return true;
			} finally {
				loadingMoreCommits = false;
			}
		},

		async commitChanges(message, push = false) {
			const state = get();
			if (state.gitCommitting || !state.cwd) return false;
			set({ gitCommitting: true });
			let refresh = false;
			try {
				const result = await window.pi.gitCommit(state.cwd, message, push);
				if (result.ok) {
					refresh = true;
					set((prev) => ({ gitEpoch: prev.gitEpoch + 1 }));
					if (result.push.kind === "pushed") get().pushNotice("success", t("git.commitPushed"), result.message);
					else if (result.push.kind === "skipped") get().pushNotice("success", t("git.commitNoRemote"), result.message);
					else if (result.push.kind === "notRequested") get().pushNotice("success", t("git.committed"), result.message);
					else get().pushNotice("warning", t("git.commitPushFailed"), result.push.error);
					return true;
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
					case "commitFailed":
						get().pushNotice("error", t("git.commitFailed"), result.error);
						refresh = true;
						break;
				}
				return false;
			} catch (error) {
				get().pushNotice("error", t("git.commitFailed"), errorMessage(error));
				refresh = true;
				return false;
			} finally {
				set({ gitCommitting: false });
				if (refresh) void get().refreshGit();
			}
		},

		async pushChanges() {
			const state = get();
			if (state.gitCommitting || !state.cwd) return;
			set({ gitCommitting: true });
			try {
				const result = await window.pi.gitPush(state.cwd);
				if (result.kind === "pushed") get().pushNotice("success", t("git.pushed"));
				else if (result.kind === "skipped") get().pushNotice("info", t("git.pushNoRemote"));
				else if (result.kind === "failed") get().pushNotice("warning", t("git.pushFailed"), result.error);
			} catch (error) {
				get().pushNotice("error", t("git.pushFailed"), errorMessage(error));
			} finally {
				set({ gitCommitting: false });
				void get().refreshGit();
			}
		},

		async stageChange(path) {
			const cwd = get().cwd;
			if (!cwd) return;
			try {
				const result = await window.pi.gitStage(cwd, path);
				if (!result.ok) get().pushNotice("error", t("git.actionFailed"), result.error);
			} catch (error) {
				get().pushNotice("error", t("git.actionFailed"), errorMessage(error));
			} finally {
				void get().refreshGit();
			}
		},

		async unstageChange(path) {
			const cwd = get().cwd;
			if (!cwd) return;
			try {
				const result = await window.pi.gitUnstage(cwd, path);
				if (!result.ok) get().pushNotice("error", t("git.actionFailed"), result.error);
			} catch (error) {
				get().pushNotice("error", t("git.actionFailed"), errorMessage(error));
			} finally {
				void get().refreshGit();
			}
		},

		async discardChange(path) {
			const state = get();
			if (!state.cwd) return;
			try {
				const result = await window.pi.gitDiscard(state.cwd, path);
				if (!result.ok) {
					get().pushNotice("error", t("git.actionFailed"), result.error);
					return;
				}
				const root = state.gitStatus?.root ?? state.cwd;
				const abs = absolutePathOf(root, path);
				set((prev) => ({
					gitEpoch: prev.gitEpoch + 1,
					...(prev.diffChange?.path === path ? { diffChange: null } : {}),
					...(prev.previewPath === abs ? { previewPath: null } : {}),
				}));
			} catch (error) {
				get().pushNotice("error", t("git.actionFailed"), errorMessage(error));
			} finally {
				void get().refreshGit();
			}
		},

		notifyFileSaved() {
			set((prev) => ({ gitEpoch: prev.gitEpoch + 1 }));
			void get().refreshGit();
		},
	};
}
