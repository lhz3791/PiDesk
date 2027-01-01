/**
 * The renderer store's state contract.
 *
 * Feature action modules import this type; only the type checker sees it, so
 * feature code can depend on the whole store without a runtime cycle.
 */
import type {
	AgentEvent,
	BootstrapPayload,
	ExtensionUiRequest,
	GitChange,
	GitCommit,
	GitStatus,
	HarnessCapabilities,
	HarnessConfigOption,
	HarnessId,
	HarnessInfo,
	ImageContent,
	KernelId,
	KernelAddProblem,
	KernelUpdate,
	ModelSummary,
	PiStatusPayload,
	ProjectTrustState,
	SessionState,
	SessionStats,
	SessionSummary,
	StderrLine,
	ThinkingLevel,
} from "@shared/protocol/types";
import type { RateDetails, RateWindow, StreamingState, ToolRun, TranscriptItem } from "../features/chat/model";
import type { CachedTranscript } from "../features/chat/lib/path-cache";
import type { WorkspaceView } from "../features/workspace/model";
import type { SplitPane } from "../features/split/model";

export type NoticeLevel = "info" | "warning" | "error" | "success";

export interface Notice {
	scope?: "sessionOpen";
	id: string;
	level: NoticeLevel;
	message: string;
	detail?: string;
	timestamp: number;
}

/**
 * The desktop's own continuation after an upstream failure, as the view shows it.
 *
 * It is not `session.isStreaming`: the failed run has already settled and pi is
 * idle during the backoff. Keeping that state apart is what lets the composer
 * offer a stop without claiming a turn is running.
 */
export interface AutoContinueState {
	sessionKey: string;
	sessionPath?: string;
	attempt: number;
	maxAttempts: number;
	delayMs: number;
}

/**
 * Saved history, rendered in place of the chat.
 *
 * The preview reads saved messages independently of the current live session.
 */
export interface SessionPreview {
	summary: SessionSummary;
	historyEntryId?: string;
	/** Hide archive actions for a live session preview. */
	readOnly?: boolean;
	locked?: boolean;
	focus?: { id: string; nonce: number };
	loading: boolean;
	items: TranscriptItem[];
	tools: Record<string, ToolRun>;
	error?: string;
}

export interface PiStore {
	bootstrap?: BootstrapPayload;
	status: PiStatusPayload["status"];
	statusMessage?: string;
	statusStderr?: string;
	/** True while the selected CLI needs setup. Keep offline browsing available. */
	runtimeMissing: boolean;
	/** True while the user's explicit runtime re-detection is in flight. */
	checkingRuntime: boolean;
	/** Set after an explicit re-check still failed to locate pi, to show inline feedback. */
	runtimeCheckFailed: boolean;
	/**
	 * True while the resumed session is on screen without its pi process: the
	 * transcript came from the file and the first interaction boots the process
	 * (`wake`). Keeps an app that is only read from holding a pi process — and
	 * its copy of every MCP server — for a session nobody typed into.
	 */
	dormant: boolean;
	cwd: string;
	/**
	 * Every folder open in this environment, by registry key. Only the active one
	 * is mirrored into the flat fields below; the others keep the listing and
	 * the session they were left on, so switching back is instant.
	 */
	workspaces: Record<string, WorkspaceView>;
	/** Registry order, which is also the order the switcher shows. */
	workspaceOrder: string[];
	/** Key of the workspace the flat fields describe. */
	activeWorkspaceKey: string;
	/**
	 * Process behind the transcript currently on screen. Background sessions keep
	 * their own process; events for them are buffered instead of being folded into
	 * the visible transcript.
	 */
	activeSessionKey?: string;
	/**
	 * Path of the untouched new session the app opened, if any. Only one may exist
	 * at a time: `newSession` focuses this one instead of spawning another process.
	 */
	blankSessionPath?: string;
	/** Session paths whose agent is running (active or in the background). */
	runningSessions: Record<string, boolean>;
	/**
	 * A continuation the app has scheduled after an upstream failure. Only the
	 * session on screen shows it; a background session's announcement is buffered
	 * with its other events and restored when the user opens it again.
	 */
	autoContinue: AutoContinueState | null;
	/**
	 * The session file the screen shows, set by the answer that opens it. It is
	 * not `session?.sessionFile`: while a process loads a session pi has no state
	 * to report yet, but the open is already on screen.
	 */
	activePath?: string;
	/**
	 * The open the app has not settled yet: a clicked row (`path`), or a fresh
	 * session that has no file until pi reserves one. While non-null the composer
	 * holds its send — the process behind the screen is loading, or is not the one
	 * the draft would go to — and the sidebar lights `path` so a click never reads
	 * as ignored. The answer settles it; a session that is still loading settles
	 * it with its `ready` status instead.
	 */
	opening: { path?: string; harnessId?: HarnessId } | null;
	/** Cached transcript rendered while a session switch is still in flight. */
	openingPreview: CachedTranscript | null;
	/**
	 * Session paths whose background run settled while another session was on
	 * screen. The sidebar keeps a green dot until that row is opened; a new run in
	 * the same session takes it away again.
	 */
	finishedSessions: Record<string, boolean>;
	/**
	 * Latest measured output rate per session path. The sidebar colours its pulsing
	 * dot from this; the status bar reads the open session's `liveRate` directly.
	 */
	sessionRates: Record<string, number>;
	/** Set while the open project is trusted for this process only. */
	trustNotice: ProjectTrustState | null;

	session: SessionState | null;
	/** Identifies the latest live history read until it succeeds or the view changes. */
	transcriptRead?: symbol;
	/** Index of the first loaded message when history is tail-paginated. */
	transcriptOffset: number;
	/** Total messages reported by the backend for the active session. */
	transcriptTotal: number;
	loadingEarlier: boolean;
	items: TranscriptItem[];
	tools: Record<string, ToolRun>;
	streaming: StreamingState | null;
	/** Output tokens per second of the response streaming right now. */
	liveRate?: number;
	rateDetails?: RateDetails;
	/** Last sampler window, derived from the streamed characters (see lib/throughput.ts). */
	rateSample?: RateWindow;
	/** Wall-clock start of the message in flight, the baseline for TTFT. */
	rateStartedAt?: number;
	/** When the message in flight produced its first token: the generation baseline. */
	firstTokenAt?: number;
	/** When it produced the latest one: the settled rate is measured over this span. */
	lastTokenAt?: number;
	/** How long the message in flight waited for that first token, in milliseconds. */
	ttft?: number;
	/**
	 * When pi started the run on screen (its `agent_start`). The run timer counts
	 * from here, so it covers the whole task — every tool call and every model
	 * call — rather than one message's generation.
	 */
	runStartedAt?: number;
	/**
	 * When that run settled, in the same clock as its start. It stays set while the
	 * finished run is on screen so the bar can show how long the task took; the
	 * next `agent_start` clears it.
	 */
	runSettledAt?: number;
	/**
	 * Characters per token learned from settled messages. Providers only report
	 * output tokens at the end of a message, so the live number is estimated; this
	 * keeps that estimate honest for the current model and content type.
	 */
	charsPerToken: number;
	/**
	 * A history jump or a local send that resumes following the bottom.
	 * The nonce lets consecutive requests target the same place.
	 */
	transcriptFocus?: { id: string; nonce: number } | { bottom: true; nonce: number };
	/** True while the transcript's find bar is open; ⌘/Ctrl+F opens it, Esc closes. */
	searchOpen: boolean;
	queue: { steering: string[]; followUp: string[] };
	/** Attachments parallel to `queue`, since pi's queue_update only carries text. */
	queueImages: { steering: Array<ImageContent[] | undefined>; followUp: Array<ImageContent[] | undefined> };

	models: ModelSummary[];
	thinkingLevels: ThinkingLevel[];
	/** Curated built-in harnesses reported by the host. */
	harnesses: HarnessInfo[];
	/** Harness owning the active session on screen. */
	activeHarness: HarnessId;
	/** Runtime capabilities declared by the active harness. */
	activeCapabilities: HarnessCapabilities;
	/** Dynamic config options (mode / thinking / effort) for the active session. */
	configOptions: HarnessConfigOption[];
	stats: SessionStats | null;
	sessions: SessionSummary[];
	/** Sessions of the open workspace that were put away, shown on demand. */
	archivedSessions: SessionSummary[];
	/** True while the sidebar shows the archived list instead of the live one. */
	archiveOpen: boolean;
	/**
	 * Non-null while the sidebar is in selection mode. Session ids are the
	 * `SessionSummary.path` values; an empty array means "selection active but
	 * nothing marked yet".
	 */
	selection: string[] | null;
	/** Anchor for shift-click range selection. */
	selectionAnchor: string | null;
	/** True while a batch delete request is in flight. */
	deletingSessions: boolean;
	/** True while an archive or restore request is in flight. */
	archivingSessions: boolean;

	notices: Notice[];
	pendingUi: ExtensionUiRequest[];
	widgets: Record<string, string[]>;
	statusEntries: Record<string, string>;
	/**
	 * MCP servers pi reported as unusable at startup, by name, with its wording as
	 * the reason. The MCP panel greys those rows out; nothing raises a toast, since
	 * an unreachable server is the state of the machine rather than a failed action.
	 */
	mcpProblems: Record<string, string>;

	initialize(): Promise<void>;
	start(options?: {
		cwd?: string;
		sessionPath?: string;
		restart?: boolean;
		defer?: boolean;
		harnessId?: HarnessId;
	}): Promise<void>;
	/**
	 * Adopts a session another window opened. It never calls `start`: the main
	 * process already moved the shared agent, so the same call here would be a
	 * second open that could race the view it is trying to mirror.
	 */
	handleSessionOpen(payload: PiStatusPayload): Promise<void>;
	/** Adopts a workspace switch another window made. */
	handleBootstrapChanged(bootstrap: BootstrapPayload): Promise<void>;
	/** Boots the pi process behind a dormant resume; a no-op once one is booting. */
	wake(): Promise<void>;
	restartAgent(): Promise<void>;
	addingKernel?: KernelId;
	kernelAuth?: { id: KernelId; cwd: string; path?: string; sessionKey?: string };
	showCodexLogin(): void;
	dismissKernelAuth(): void;
	kernelAddError?: { id: KernelId; reason: KernelAddProblem };
	addKernel(id: KernelId): Promise<KernelUpdate | undefined>;
	startKernel(id: KernelId): Promise<boolean>;
	retryRuntime(): Promise<boolean>;
	refreshingHarnesses: boolean;
	refreshMissingHarnesses(): Promise<void>;
	/**
	 * Restores the stored view for `key` (when present), then replays everything
	 * the session emitted while it was in the background. Returns true when the
	 * transcript could not be restored and must be re-read from pi.
	 */
	activateSession(key: string | undefined, open?: PiStatusPayload): boolean;
	/** True while the workspace switcher dialog is open. */
	workspaceDialogOpen: boolean;
	/**
	 * The workspace file shown inline in the main area instead of the
	 * transcript; `null` when the chat is on screen. A workspace switch closes
	 * it, so a stale folder's file is never left open.
	 */
	previewPath: string | null;
	/** The working-tree change whose comparison is inline in the main area. */
	diffChange: GitChange | null;
	/**
	 * The commit whose changed files the git tab's tree lists. One viewer at a
	 * time: selecting a commit closes the file preview and the working-tree
	 * comparison.
	 */
	diffCommit: GitCommit | null;
	/**
	 * The selected commit's changed files, in display order. `null` while the
	 * read is in flight or failed; the git tab's tree lists them and the open
	 * file pane steps through them.
	 */
	commitFiles: GitChange[] | null;
	/** True when the commit's file list could not be read (vanished, unborn HEAD). */
	commitFilesFailed: boolean;
	/** The selected commit's file whose comparison is inline in the main area. */
	commitFile: GitChange | null;
	/**
	 * Read-only view of an archived session. The sidebar row opens it where the
	 * chat was, and the composer stays closed because there is no process to send a
	 * prompt to.
	 */
	sessionPreview: SessionPreview | null;
	/**
	 * Sessions shown beside the active one. Each has its own pi process and folds
	 * its own events; the active session stays in the flat fields above.
	 */
	extraPanes: SplitPane[];
	/**
	 * Every visible split cell in grid order, active included. Rendering from this
	 * list keeps a pane in place when it is selected; `extraPanes` membership no
	 * longer decides where a session sits.
	 */
	splitOrder: string[];
	/**
	 * The open workspace's git status. The git tab renders it and the diff pane
	 * reads its change list, so stepping to the previous or next file follows
	 * the same order the tab shows.
	 */
	gitStatus: GitStatus | null;
	/** True when the status call failed or the workspace is not a repository. */
	gitUnavailable: boolean;
	/**
	 * Recent commits of the open workspace, newest first, refreshed with the
	 * status. The git tab lists them and a click selects one in the file tree.
	 */
	gitCommits: GitCommit[];
	/** True when older commits exist beyond the pages currently loaded in `gitCommits`. */
	gitCommitsHasMore: boolean;
	/**
	 * True while the one-click commit runs: the model is writing a message, or
	 * git is committing and pushing. The button stays disabled for the whole span
	 * so a second click cannot start a competing summary.
	 */
	gitCommitting: boolean;
	/**
	 * Bumped whenever a run settles: the moment pi may have written files, so
	 * the files and git panels use it as their "refresh now" signal.
	 */
	gitEpoch: number;
	/**
	 * Restarts the open pi process so a saved model provider (or endpoint) is
	 * readable. pi only reads `models.json` when it boots, and a run in flight is
	 * never cut off: the caller is told to wait instead.
	 */
	applyModelProviders(): Promise<void>;
	openWorkspaceDialog(): void;
	closeWorkspaceDialog(): void;
	openPreview(path: string): void;
	closePreview(): void;
	openDiff(change: GitChange): void;
	closeDiff(): void;
	/**
	 * Selects a commit so the git tab lists its changed files (the first one
	 * opens as soon as the list lands); clicking the same commit again closes it.
	 */
	openCommit(commit: GitCommit): void;
	closeCommit(): void;
	/** Shows one file of the selected commit inline; clicking the same row again closes it. */
	openCommitFile(change: GitChange): void;
	closeCommitFile(): void;
	/** Reads an archive or a history entry outside the active context without switching pi sessions. */
	previewSession(
		entry: SessionSummary,
		historyEntryId?: string,
		options?: { readOnly?: boolean; locked?: boolean },
	): Promise<void>;
	closeSessionPreview(): void;
	/** Re-reads the working-tree status and recent commits; the git tab and the diff pane both feed on them. */
	refreshGit(): Promise<void>;
	/** Loads the next page of commits when `gitCommitsHasMore` is true; resolves false on fetch error. */
	loadMoreCommits(): Promise<boolean>;
	/** Commits staged (or all) changes natively and optionally pushes; resolves true when committed. */
	commitChanges(message?: string, push?: boolean): Promise<boolean>;
	/** Pushes local commits to the configured remote natively. */
	pushChanges(): Promise<void>;
	/** Stages one file or all changes when `path` is omitted. */
	stageChange(path?: string): Promise<void>;
	/** Unstages one file or all changes when `path` is omitted. */
	unstageChange(path?: string): Promise<void>;
	/** Discards working-tree changes for one path. */
	discardChange(path: string): Promise<void>;
	/** Notifies workspace panels that a file save completed outside an agent turn. */
	notifyFileSaved(): void;
	/**
	 * A branch switch rewrote the worktree on disk: refresh signal for the
	 * files and git panels, and the inline viewer goes with it because its
	 * content described the previous branch.
	 */
	branchSwitched(): void;
	/**
	 * Brings `cwd` on screen: opens it beside the other folders when it is not open
	 * yet, or focuses it when it is. It never restarts pi.
	 */
	openWorkspace(cwd: string): Promise<void>;
	/** Makes another open workspace the one on screen, restoring its view. */
	focusWorkspace(key: string): Promise<void>;
	/** Closes a folder and its idle processes; the active view moves to a neighbour. */
	closeWorkspace(key: string): Promise<void>;
	/** Moves one open workspace before or after another and persists the new order. */
	reorderWorkspaces(from: string, to: string, after?: boolean): Promise<void>;
	/** Re-reads one workspace's session listing, active or in the background. */
	refreshWorkspaceSessions(key: string): Promise<void>;
	/** Re-reads the registry, which another window may have changed. */
	refreshWorkspaceList(): Promise<void>;
	/** Persist a decision in pi's trust store, restarting when denying so it takes effect. */
	rememberProjectTrust(trusted: boolean): Promise<void>;
	dismissTrustNotice(): void;
	/**
	 * Sends the draft. While a run streams the message steers into the running
	 * turn directly; an idle session starts a new run.
	 */
	sendPrompt(text: string, images?: ImageContent[]): Promise<boolean>;
	/**
	 * Steers the running turn: the message joins the conversation mid-run, so it
	 * echoes optimistically and pi's echo replaces it. Only offered while a run
	 * streams; on a settled run pi rejects the steer.
	 */
	steerRun(text: string, images?: ImageContent[]): Promise<boolean>;
	/**
	 * Drops one queued message. pi can only clear the whole queue, so the
	 * remaining messages are put back in their original order. Returns false when
	 * pi refused and the queue was left alone.
	 */
	removeQueuedMessage(kind: "steering" | "followUp", index: number): Promise<boolean>;
	/**
	 * Takes one queued message back into the composer, text and attachments
	 * included: the badge leaves the queue and the prompt becomes an editable
	 * draft again instead of being delivered unread.
	 */
	editQueuedMessage(kind: "steering" | "followUp", index: number): Promise<void>;
	/**
	 * Forks the session from the user message carrying this text: the transcript
	 * reloads without everything after it and the prompt lands in the composer
	 * for editing, like pi's own fork flow.
	 */
	forkFromMessage(text: string, fromEnd?: number, entryId?: string): Promise<void>;
	/**
	 * Forks at an entry the history tree names, which knows the id outright — no
	 * text matching, so a prompt the user sent twice forks where they clicked.
	 */
	forkFromEntry(entryId: string): Promise<void>;
	/**
	 * Takes a user message back: everything after it leaves the branch and the
	 * prompt (text and images) returns to the composer for editing. `fromEnd` picks
	 * among identical texts, counting back from the newest prompt.
	 */
	revertMessage(text: string, fromEnd?: number, entryId?: string): Promise<void>;
	abort(): Promise<void>;
	/**
	 * Opens a new session, or focuses the untouched one that is already open.
	 * `force` is for deleting that blank session, which needs a replacement first;
	 * `cwd` starts it in another open project and moves the view there.
	 */
	newSession(options?: { force?: boolean; cwd?: string; harnessId?: HarnessId }): Promise<void>;
	/**
	 * Opens a session in the main column. `fromSplit` is the pane's own focus path,
	 * which keeps the closed previous session in the grid; `closeActive` removes
	 * it instead, so closing the main column promotes the next pane. `cwd` names
	 * the folder a cross-project pane runs in; without it the open stays here.
	 */
	switchSession(path: string, options?: { fromSplit?: boolean; closeActive?: boolean; cwd?: string }): Promise<void>;
	/**
	 * Opens one session of a project in the rail, moving the main column to that
	 * project when the row belongs to another one. The panes stay where they are.
	 */
	openWorkspaceSession(key: string, path: string): Promise<void>;
	/**
	 * Opens another session in a split pane without moving the active one. `cwd`
	 * names the project the session belongs to; the active folder is the default.
	 */
	addSplitPane(path: string, cwd?: string): Promise<void>;
	/**
	 * Starts a new session in the main column and moves the one on screen into a
	 * pane, so a fresh conversation begins beside the work it grew out of. `cwd`
	 * starts it in another open project.
	 */
	newSplitSession(cwd?: string): Promise<void>;
	/** Makes a pane the active column, moving the old active session into its slot. */
	focusSplitPane(path: string): Promise<void>;
	/** Closes the main column; the first extra pane is promoted, the rest stay put. */
	closeActivePane(): Promise<void>;
	closeSplitPane(path: string): void;
	/**
	 * Moves a pane to another cell of the grid. `after` places it past the target
	 * instead of before it, matching the side of the drop hint the user saw.
	 */
	reorderSplitPanes(from: string, to: string, after?: boolean): void;
	/** Drops panes whose sessions left the workspace (deleted or archived). */
	forgetSplitPanes(paths: string[]): void;
	/** Applies a background process's status to the pane that owns it. */
	handleSplitStatus(payload: PiStatusPayload): void;
	/** Re-reads one pane's session state through its own process. */
	refreshSplitPane(path: string): Promise<void>;
	refreshSplitStats(path: string): Promise<void>;
	/** Sends the live pane processes to the main process's retention pin. */
	syncSplitRetention(): void;
	/**
	 * Applies a process status. Nothing on the status channel happens before the
	 * answer that introduces its session key (the main process defers it), so a
	 * `ready` here is the first state of a session that was opened while loading.
	 */
	handleStatus(payload: PiStatusPayload): void;
	refreshSessions(): Promise<void>;
	beginSelection(path?: string): void;
	toggleSelection(path: string, options?: { range?: boolean }): void;
	selectAllSessions(): void;
	cancelSelection(): void;
	/** Deletes every selected session; no confirmation step. */
	deleteSelected(): Promise<void>;
	/** Deletes one session row; no confirmation step. */
	deleteOne(path: string): Promise<void>;
	/** Archives every selected session; no confirmation step. */
	archiveSelected(): Promise<void>;
	/** Archives one session row; no confirmation step. */
	archiveOne(path: string): Promise<void>;
	/** Moves sessions into the archive; the open session is closed first, like a delete. */
	archiveSessions(paths: string[]): Promise<void>;
	/** Switches the sidebar to the archived list and leaves selection mode. */
	openArchive(): void;
	/** Switches the sidebar back to the live sessions list. */
	closeArchive(): void;
	restoreOne(path: string): Promise<void>;
	/** Restores every selected archived session; no confirmation step. */
	restoreSelected(): Promise<void>;
	/** Moves archived sessions back into the live list. */
	restoreSessions(paths: string[]): Promise<void>;
	deleteSessions(paths: string[]): Promise<void>;
	refreshState(): Promise<void>;
	/**
	 * Reads what an open session needs besides its transcript: the model list,
	 * the thinking levels and the statistics. Only safe once the process reports
	 * its state — pi answers RPC reads while a load is still running, with the
	 * session being left.
	 */
	refreshDetails(): Promise<void>;
	/** Re-reads only the statistics (context, tokens, cost) the header and status bar show. */
	refreshStats(): Promise<void>;
	loadTranscript(range?: "all" | "tail"): Promise<void>;
	loadEarlierMessages(limit?: number, panePath?: string): Promise<boolean>;
	/** Scroll the transcript to one of its items and mark it for a moment. */
	focusTranscriptItem(id: string): void;
	/** Opens the transcript's find bar and focuses its input. */
	openSearch(): void;
	/** Closes the find bar; the query survives until the next session. */
	closeSearch(): void;
	setModel(provider: string, modelId: string): Promise<void>;
	cycleModel(): Promise<void>;
	setThinkingLevel(level: ThinkingLevel): Promise<void>;
	cycleThinkingLevel(): Promise<void>;
	setConfigOption(optionId: string, value: string): Promise<void>;
	compact(): Promise<void>;
	renameSession(path: string, name: string, workspaceKey?: string): Promise<void>;
	respondUi(response: { id: string; value?: string; confirmed?: boolean; cancelled?: boolean }): void;
	pushNotice(level: NoticeLevel, message: string, detail?: string, scope?: Notice["scope"]): void;
	dismissNotice(id: string): void;
	/**
	 * Folds one event into the open view. `observedAt` is when the process delivered
	 * it; replaying a background session passes the recorded moment so that run keeps
	 * its own timeline instead of being timed by the replay.
	 */
	handleEvent(event: AgentEvent, observedAt?: number): void;
	handleExtensionUi(request: ExtensionUiRequest): void;
	/**
	 * Presents one stderr line a pi process (or a server it owns) wrote while
	 * running. Those lines are the only place a healthy process reports upstream
	 * failures, so they are never dropped.
	 */
	handleStderr(line: StderrLine): void;
	resetTranscript(): void;
}
