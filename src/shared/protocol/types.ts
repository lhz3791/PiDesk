/**
 * Types shared between the backend host bridge and the renderer. These
 * intentionally re-describe only the parts of the pi RPC
 * protocol that the desktop UI consumes, so the renderer never imports
 * pi's Node-only package.
 */

import type { CompactOutcome } from "../domain/compaction";
import type { HarnessCapabilities, HarnessConfigOption, HarnessId, HarnessInfo } from "../domain/harness";
import type { SessionTreePayload } from "../domain/session-tree";
import type { UiSettings } from "../domain/settings";

export type { HarnessCapabilities, HarnessConfigOption, HarnessId, HarnessInfo };

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Where the pi CLI was found. */
export interface PiRuntimeInfo {
	/** Absolute path to the pi CLI entry point. */
	cliPath: string;
	/** How the path was resolved. */
	source: "setting" | "bundled" | "path" | "managed" | "node_modules";
	/** pi version if it could be determined. */
	version?: string;
	nodePath: string;
	nodeTooOld?: boolean;
}

export type KernelId = "pi" | "codex" | "opencode" | "grok";
export interface KernelUpdate {
	id: KernelId;
	/** Exact CLI entry point used to verify the update target. */
	path?: string;
	/** User configuration directory for display only. The native host resolves it again on click. */
	configDir?: string;
	current?: string;
	latest?: string;
	method: "pi" | "codex" | "opencode" | "grok" | "npm" | "brew" | "external";
	automatic: boolean;
	status: "missing" | "unknown" | "available" | "current" | "failed";
}
export type KernelAddProblem =
	"busy" | "node" | "npm" | "conflict" | "permission" | "network" | "space" | "verify" | "failed";
export type KernelAddResult =
	{ status: "added"; harness: HarnessInfo; kernel: KernelUpdate } | { status: "failed"; reason: KernelAddProblem };
export type KernelInstallResult = { status: "busy" | "cancelled" } | { status: "installed"; kernel: KernelUpdate };

/** Outcome of checking the signed release feed for a newer PiDesk build. */
export interface AppUpdateCheckResult {
	status: "up-to-date" | "available" | "unconfigured" | "unsupported";
	/** Version this desktop app is running. */
	current: string;
	/** Newest version named by the feed, when it could be read. */
	latest?: string;
	notes?: string;
	publishedAt?: string;
	/** Size of the platform installer, in bytes. */
	size?: number;
}

/** Outcome of downloading and installing a PiDesk update package. */
export interface AppUpdateInstallResult {
	ok: boolean;
	version?: string;
	/** Set when the install could not start for a reason the UI names itself. */
	code?: "busy" | "unsupported";
	/** Raw installer or downloader failure, shown as the notice detail. */
	error?: string;
}

export interface ModelSummary {
	id: string;
	name: string;
	provider: string;
	providerName?: string;
	api: string;
	reasoning: boolean;
	/** Pi's provider effort for each native level. Null disables a level. */
	thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
	input: string[];
	contextWindow: number;
	maxTokens: number;
}

export interface SessionState {
	/** A saved Codex thread can be read before its provider is connected. */
	loginRequired?: boolean;
	model?: ModelSummary;
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	sessionFile?: string;
	sessionId: string;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	messageCount: number;
	pendingMessageCount: number;
	configOptions?: HarnessConfigOption[];
}

export interface ContextUsage {
	tokens: number | null;
	contextWindow: number | null;
	percent: number | null;
}

export interface SessionStats {
	sessionFile?: string;
	sessionId: string;
	userMessages: number;
	assistantMessages: number;
	toolCalls: number;
	totalMessages: number;
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
	cost: number;
	contextUsage?: ContextUsage;
	/** Last measurable OpenCode call, excluding the tool wait. */
	lastResponse?: { tokens: number; durationMs: number };
}

export interface SessionSummary {
	path: string;
	id: string;
	cwd: string;
	name?: string;
	created: string;
	modified: string;
	messageCount: number;
	firstMessage: string;
	/**
	 * Whether the last stored turn has no clean ending: the process stopped while
	 * the user message was unanswered, a tool call was running, or the assistant
	 * last reported an error. The launch resume continues exactly these sessions
	 * even when the app that crashed left no journal behind.
	 */
	unfinished?: boolean;
	/**
	 * True only when the last assistant message stopped normally. A journal entry
	 * may be dropped when this proves the turn was over; an `aborted` stop does not
	 * count, because pi writes it both for the user's own stop and for a quit that
	 * cut a run short.
	 */
	endedCleanly?: boolean;
	/**
	 * Session id this file was branched from, when pi forked it.
	 *
	 * pi writes the parent's *path* into the new file's header, but a session that
	 * is later archived moves, so the listing links the family by id instead.
	 */
	forkedFrom?: string;
	/** Owning harness; omitted means `"pi"` for backward compatibility. */
	harnessId?: HarnessId;
}

/**
 * The session pi currently has open, taken from `get_state`.
 *
 * `sessionFile` is reserved when a session is created but a new session is only
 * written to disk once it holds a real message, so this is the only way to show
 * it in the sidebar right away.
 */
export interface LiveSession {
	sessionFile: string;
	sessionId: string;
	sessionName?: string;
	cwd?: string;
	/** Stable id of the pi process that owns this session for this app run. */
	sessionKey?: string;
	/** Whether the agent is currently streaming in this session. */
	isStreaming?: boolean;
	/**
	 * Messages pi holds for the session. An untouched new session reserves its
	 * file before it holds one; the file itself is only written with the first
	 * message, so zero here means the session has nothing stored yet.
	 */
	messageCount: number;
	harnessId?: HarnessId;
}

/** One session file changed outside the live event stream. */
export interface SessionsChangedPayload {
	/** Workspace whose listing changed; `undefined` for an app-wide write. */
	cwd: string;
}

export interface DeleteSessionsResult {
	/** Paths that no longer exist on disk after the operation. */
	deleted: string[];
	/** Per-path failures; the rest of a batch still proceeds. */
	failed: { path: string; error: string }[];
	/** How many of `deleted` went to the OS trash instead of being unlinked. */
	movedToTrash: number;
	/** How many of `deleted` were unlinked permanently (no trash CLI available). */
	permanentlyDeleted: number;
}

/**
 * Outcome of moving sessions between the workspace list and the archive.
 * `moved` holds the paths as the caller passed them, so it maps straight back
 * onto the rows the sidebar is showing; the new locations come from re-listing.
 */
export interface MoveSessionsResult {
	moved: string[];
	/** Per-path failures; the rest of a batch still proceeds. */
	failed: { path: string; error: string }[];
}

// ---------------------------------------------------------------------------
// Transcript values (mirrors of pi's message types, trimmed to what the UI reads)
// ---------------------------------------------------------------------------

export interface TextContent {
	type: "text";
	text: string;
}

export interface ImageContent {
	type: "image";
	data: string;
	mimeType: string;
}

export interface ThinkingContent {
	type: "thinking";
	thinking: string;
	redacted?: boolean;
}

export interface ToolCallContent {
	type: "toolCall";
	id: string;
	name: string;
	arguments: Record<string, unknown>;
}

export type AssistantContent = TextContent | ThinkingContent | ToolCallContent;

export interface UsageInfo {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** Subset of `cacheWrite` written with 1h retention; only Anthropic reports this split. */
	cacheWrite1h?: number;
	/** Reasoning tokens, a subset of `output`; absent when the provider does not report them. */
	reasoning?: number;
	totalTokens: number;
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
		/** True when `total` is the provider's own billed figure rather than a catalog estimate. */
		totalFromProvider?: boolean;
	};
}

export interface UserMessage {
	role: "user";
	/** Desktop display cache only. Never sent back to pi. */
	displayKey?: string;
	content: string | (TextContent | ImageContent)[];
	timestamp: number;
}

export interface AssistantMessage {
	role: "assistant";
	content: AssistantContent[];
	api: string;
	provider: string;
	model: string;
	usage: UsageInfo;
	stopReason: string;
	errorMessage?: string;
	timestamp: number;
	/**
	 * Milliseconds from `timestamp` until the response ended, measured with pi's
	 * monotonic clock. Absent for stored sessions pi wrote before it recorded this.
	 */
	durationMs?: number;
}

export interface ToolResultMessage {
	role: "toolResult";
	/** When recorded, timestamp marks the end of this interval. */
	durationMs?: number;
	displayKey?: string;
	toolCallId: string;
	toolName: string;
	content: (TextContent | ImageContent)[];
	details?: unknown;
	isError: boolean;
	timestamp: number;
	usage?: UsageInfo;
}

export interface BashExecutionMessage {
	role: "bashExecution";
	command: string;
	output: string;
	exitCode?: number;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
	timestamp: number;
}

export interface CustomMessage {
	role: "custom";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	timestamp: number;
}

export interface CompactionSummaryMessage {
	role: "compactionSummary";
	summary: string;
	tokensBefore: number;
	timestamp: number;
}

export interface BranchSummaryMessage {
	role: "branchSummary";
	summary: string;
	fromId: string | null;
	timestamp: number;
}

export interface SystemMessage {
	role: "system";
	content: string | TextContent[];
	timestamp: number;
}

export type TranscriptMessage = (
	| SystemMessage
	| UserMessage
	| AssistantMessage
	| ToolResultMessage
	| BashExecutionMessage
	| CustomMessage
	| CompactionSummaryMessage
	| BranchSummaryMessage
) & { entryId?: string };

// ---------------------------------------------------------------------------
// Agent events forwarded from the RPC child process
// ---------------------------------------------------------------------------

export interface BaseEvent {
	/** Orders live events relative to a session open, even when replies overtake them. */
	eventSeq?: number;
	type: string;
	/**
	 * Which pi process emitted this event. One process runs one session, and
	 * several may be alive at once, so the renderer uses this to keep background
	 * sessions out of the open transcript.
	 */
	sessionKey?: string;
	/** Workspace of a run or dialog, for alerts that outlive the process. */
	cwd?: string;
	/** Session file of the emitting process, once pi has reserved one. */
	sessionPath?: string;
}

export interface MessageStartEvent extends BaseEvent {
	type: "message_start";
	message: TranscriptMessage;
	/**
	 * ACP steering accepted before the runtime echoes it. The live transcript shows
	 * the row as pending right away; the normal user `message_end` settles it later.
	 */
	steer?: boolean;
}

export interface MessageEndEvent extends BaseEvent {
	type: "message_end";
	message: TranscriptMessage;
}

export type AssistantStreamEvent =
	| { type: "start" }
	| { type: "text_start"; contentIndex: number }
	| { type: "text_delta"; contentIndex: number; delta: string }
	| { type: "text_end"; contentIndex: number; content: string }
	| { type: "thinking_start"; contentIndex: number }
	| { type: "thinking_delta"; contentIndex: number; delta: string }
	| { type: "thinking_end"; contentIndex: number; content: string }
	| { type: "toolcall_start"; contentIndex: number; id: string; toolName: string }
	| { type: "toolcall_delta"; contentIndex: number; delta: string }
	// Native display-only equivalent of a large delta; counts UTF-16 code units.
	| { type: "toolcall_progress"; contentIndex: number; chars: number }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCallContent }
	| { type: "done"; reason: string }
	| { type: "error"; reason: string; error?: string };

export interface MessageUpdateEvent extends BaseEvent {
	type: "message_update";
	usage?: UsageInfo;
	assistantMessageEvent: AssistantStreamEvent;
}

/** A single model response within a longer streamed assistant message. */
export interface ResponseUsageEvent extends BaseEvent {
	type: "response_usage";
	/** Absent when only a combined prompt total is available. */
	streamedOutput?: number;
	/** Matched OpenCode calls, newest first. Zero is the current window,
	 * one is the preceding response_usage boundary. No message data crosses IPC. */
	steps?: { back: number; streamedOutput: number; durationMs?: number }[];
}

export interface ToolExecutionStartEvent extends BaseEvent {
	type: "tool_execution_start";
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
}

export interface ToolExecutionUpdateEvent extends BaseEvent {
	type: "tool_execution_update";
	toolCallId: string;
	toolName: string;
	/** ACP can supply the arguments after the tool starts, independently of output. */
	args?: Record<string, unknown>;
	partialResult?: ToolResultPayload;
}

export interface ToolResultPayload {
	displayKey?: string;
	content?: (TextContent | ImageContent)[];
	details?: unknown;
}

export interface ToolExecutionEndEvent extends BaseEvent {
	type: "tool_execution_end";
	toolCallId: string;
	toolName: string;
	result?: ToolResultPayload;
	isError?: boolean;
	durationMs?: number;
}

export interface AgentEndEvent extends BaseEvent {
	type: "agent_end";
	willRetry?: boolean;
}

export interface AgentSettledEvent extends BaseEvent {
	type: "agent_settled";
	aborted?: boolean;
}

export interface AutoRetryStartEvent extends BaseEvent {
	type: "auto_retry_start";
	attempt: number;
	maxAttempts: number;
	delayMs: number;
	errorMessage: string;
}

export interface AutoRetryEndEvent extends BaseEvent {
	type: "auto_retry_end";
	success: boolean;
	attempt: number;
	finalError?: string;
}

/**
 * The desktop's own continuation turn, which is not pi's retry: it is scheduled
 * after an upstream failure pi gave up on. The event exists so the view can show
 * the wait and offer to stop it instead of letting a user turn appear from
 * nowhere; a cancelled continuation clears that wait again.
 */
export interface AutoContinueEvent extends BaseEvent {
	type: "auto_continue";
	/** True when the scheduled turn was abandoned before it ran. */
	cancelled?: boolean;
	attempt: number;
	maxAttempts: number;
	delayMs: number;
}

export interface CompactionStartEvent extends BaseEvent {
	type: "compaction_start";
	reason: "manual" | "threshold" | "overflow";
}

export interface CompactionEndEvent extends BaseEvent {
	type: "compaction_end";
	reason: string;
	result?: { summary: string; tokensBefore: number; estimatedTokensAfter?: number };
	aborted?: boolean;
	errorMessage?: string;
	willRetry?: boolean;
}

export interface QueueUpdateEvent extends BaseEvent {
	type: "queue_update";
	steering: string[];
	followUp: string[];
}

export interface SessionInfoChangedEvent extends BaseEvent {
	type: "session_info_changed";
	name?: string;
}

export interface ThinkingLevelChangedEvent extends BaseEvent {
	type: "thinking_level_changed";
	level: ThinkingLevel;
}

export interface ConfigOptionsChangedEvent extends BaseEvent {
	type: "config_options_changed";
	configOptions: HarnessConfigOption[];
}

export interface SessionStatsEvent extends BaseEvent {
	type: "session_stats";
	stats: SessionStats;
}

export interface PlainEvent extends BaseEvent {
	type:
		| "agent_start"
		| "turn_start"
		| "turn_end"
		| "summarization_retry_scheduled"
		| "summarization_retry_attempt_start"
		| "summarization_retry_finished"
		| "entry_appended";
	[key: string]: unknown;
}

export interface BashExecutionUpdateEvent extends BaseEvent {
	type: "bash_execution_update";
	id?: string;
	delta: string;
}

export interface ExtensionErrorEvent extends BaseEvent {
	type: "extension_error";
	extensionPath?: string;
	event?: string;
	error: string;
}

export type AgentEvent =
	| MessageStartEvent
	| MessageEndEvent
	| MessageUpdateEvent
	| ResponseUsageEvent
	| ToolExecutionStartEvent
	| ToolExecutionUpdateEvent
	| ToolExecutionEndEvent
	| AgentEndEvent
	| AgentSettledEvent
	| AutoRetryStartEvent
	| AutoRetryEndEvent
	| AutoContinueEvent
	| CompactionStartEvent
	| CompactionEndEvent
	| QueueUpdateEvent
	| SessionInfoChangedEvent
	| ThinkingLevelChangedEvent
	| ConfigOptionsChangedEvent
	| SessionStatsEvent
	| BashExecutionUpdateEvent
	| ExtensionErrorEvent
	| PlainEvent;

export interface PermissionOption {
	optionId: string;
	name: string;
	kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

/** Fire-and-forget / dialog requests raised by pi extensions or ACP permissions. */
export interface ExtensionUiRequest extends BaseEvent {
	type: "extension_ui_request";
	id: string;
	method:
		| "select"
		| "confirm"
		| "input"
		| "editor"
		| "notify"
		| "setStatus"
		| "setWidget"
		| "setTitle"
		| "set_editor_text"
		| "permission";
	title?: string;
	message?: string;
	options?: string[];
	placeholder?: string;
	prefill?: string;
	timeout?: number;
	notifyType?: "info" | "warning" | "error";
	statusKey?: string;
	statusText?: string;
	widgetKey?: string;
	widgetLines?: string[];
	widgetPlacement?: "aboveEditor" | "belowEditor";
	text?: string;
	toolName?: string;
	toolPreview?: string;
	permissionOptions?: PermissionOption[];
}

export interface ExtensionUiResponse {
	type: "extension_ui_response";
	id: string;
	value?: string;
	confirmed?: boolean;
	cancelled?: boolean;
	/** Routes the answer back to the process that asked the question. */
	sessionKey?: string;
}

// ---------------------------------------------------------------------------
// IPC contract
// ---------------------------------------------------------------------------

/**
 * Process lifecycle as the shell reports it. `reconnecting` covers the window
 * in which a session's pi process died on its own and its replacement is being
 * booted (the controller's crash recovery): the conversation stays on screen
 * and the session continues once the replacement reports `ready`.
 */
export type PiStatus = "starting" | "ready" | "reconnecting" | "error" | "stopped" | "stopping";

export interface PiStatusPayload {
	/** Unfinished assistant and tool previews absent from the stored transcript. */
	liveReplay?: { through: number; events: AgentEvent[] };
	status: PiStatus;
	/** The old key was retired by an in-process switch. */
	retired?: boolean;
	message?: string;
	stderr?: string;
	runtime?: PiRuntimeInfo;
	cwd?: string;
	/** Session process this status belongs to; absent for app-wide status. */
	sessionKey?: string;
	sessionPath?: string;
	/**
	 * The session's state, read once its process can answer for it. A `ready`
	 * answer always carries it; a ready status announces the first reading for a
	 * session that was still loading when its open was answered. Probing pi before
	 * that point is not an option: `get_state` answers while `switch_session` is
	 * still reading the target, with the session that is about to be left.
	 */
	state?: SessionState;
	/**
	 * The stored transcript of a session whose process is still loading, parsed
	 * from its file in the main process. The answer is `starting`: the open can
	 * put the conversation on screen now, and the `ready` status arrives later.
	 */
	transcript?: TranscriptMessage[];
	/** Starting index of `transcript` when the backend delivered a tail page. */
	transcriptOffset?: number;
	/** Total message count when the backend delivered a tail page. */
	transcriptTotal?: number;
	/**
	 * True on the `starting` answer of a deferred open: no process exists behind
	 * the session yet. The native renderer shows a blank draft or stored history
	 * and calls `wake` when the message box gets focus.
	 */
	dormant?: boolean;
	harnessId?: HarnessId;
	capabilities?: HarnessCapabilities;
	configOptions?: HarnessConfigOption[];
}

export interface StartOptions {
	cwd: string;
	/** Resume an existing session file instead of starting a fresh one. */
	sessionPath?: string;
	/** Extra arguments passed to `pi --mode rpc` (for example `-e ./my-extension.ts`). */
	args?: string[];
	/** Trust project-local resources for this run (pi's `--approve`). */
	approveProject?: boolean;
	/**
	 * Replace a live process instead of reusing it. Used after `pi update` (the
	 * old child still runs the old CLI) and after a trust decision changes.
	 */
	restart?: boolean;
	/**
	 * Open without booting pi or its MCP servers. The answer carries
	 * `dormant: true` and, for an existing file, the stored transcript. The native host
	 * also supports this on a blank launch. An explicit open can replace it.
	 */
	defer?: boolean;
	/** Built-in harness to open when starting a new session. */
	harnessId?: HarnessId;
}

export interface SendPromptPayload {
	message: string;
	images?: ImageContent[];
}

/** A user message pi can fork the session from, as `get_fork_messages` lists them. */
export interface ForkMessage {
	entryId: string;
	text: string;
}

/** Outcome of a fork: the prompt it forked from, unless an extension canceled it. */
export interface ForkOutcome {
	/** A separate session to open when the backend leaves the source active. */
	sessionPath?: string;
	images?: ImageContent[];
	text: string;
	cancelled: boolean;
}

/**
 * A user message taken back out of the conversation.
 *
 * `text`/`images` go back into the composer for editing, so the row the user
 * just sent disappears from the transcript and their draft is the prompt again.
 */
export interface RevertOutcome {
	text: string;
	/** The images that were sent with it, so re-sending is the same message. */
	images?: ImageContent[];
}

export interface PromptAccepted {
	disposition: "started" | "queued" | "handled" | "steered";
}

export interface ProjectTrustState {
	cwd: string;
	/** Decision persisted in pi's own `~/.pi/agent/trust.json`. `null` = never decided. */
	saved: boolean | null;
	/** Project has resources pi would gate (`.pi` settings/extensions/skills/…). */
	needsDecision: boolean;
	/**
	 * Trust granted for the running process only, because the workspace was opened in
	 * the app. Not persisted, so the `pi` CLI keeps asking separately.
	 */
	sessionOnly: boolean;
}

/**
 * What a folder typed into the workspace switcher points at, or why it was refused.
 *
 * The reason is a code, not a sentence: the renderer owns the wording so both
 * languages stay in `i18n/messages.ts`.
 */
export type WorkspaceResolution = { ok: true; cwd: string } | { ok: false; reason: "missing" | "not-directory" };

/** One row of the workspace switcher's folder list. */
export interface DirectoryEntry {
	name: string;
	path: string;
}

/**
 * The folder the switcher is showing and its subfolders. The renderer walks the
 * file system through this instead of the system picker: what the dialog displays
 * is exactly what gets opened.
 */
export interface DirectoryListing {
	cwd: string;
	/** The folder above `cwd`, or null when `cwd` is the file system root. */
	parent: string | null;
	folders: DirectoryEntry[];
	/** More subfolders exist than were listed. */
	truncated: boolean;
}

/**
 * Folders that complete the last segment of the typed path. `common` is what one
 * Tab press inserts: the shared spelling of every candidate, with a separator
 * when a single folder is left.
 */
export interface WorkspaceCompletion {
	/** What the user typed for the last segment, before any expansion of `~`. */
	prefix: string;
	common: string;
	matches: string[];
}

/**
 * A folder the app keeps open at once.
 *
 * The key is stable for this run and names the folder on the host the agent
 * drives: a local path, and later the same path on a remote connection. The
 * label is what the switcher prints, disambiguated when two open folders share
 * a basename.
 */
export interface OpenWorkspace {
	key: string;
	cwd: string;
	label: string;
}

/** What the switcher shows for the typed path. */
export interface WorkspaceBrowse {
	/** The path is a folder: these are its subfolders. */
	listing: DirectoryListing | null;
	/** The path is incomplete: these folders complete it. */
	completion: WorkspaceCompletion;
}

/** Live work selected by the host, including sessions outside the listed workspace. */
export interface StartupSession {
	cwd: string;
	sessionPath: string;
}

export interface BootstrapPayload {
	cwd: string;
	runtime?: PiRuntimeInfo;
	/** True when bootstrap explicitly confirmed no local pi CLI is installed. */
	runtimeMissing?: boolean;
	/** Folders open at once; the sidebar shows one of them at a time. */
	workspaces: OpenWorkspace[];
	/** Key of the workspace the payload's `cwd` and session listing describe. */
	activeWorkspace: string;
	/** Sessions of the workspace being opened; the sidebar only ever shows these. */
	sessions: SessionSummary[];
	/** Archived sessions of the same workspace, kept out of the main list. */
	archivedSessions: SessionSummary[];
	platform: string;
	/** Version of the PiDesk desktop shell itself (not the pi CLI). */
	appVersion?: string;
	/**
	 * The session the main process already has open, when another window
	 * attaches to a running app.
	 */
	activeView?: PiStatusPayload;
	startupSession?: StartupSession | null;
	/**
	 * Session files whose process is streaming a run right now.
	 */
	runningSessions?: string[];
	/** Curated built-in harnesses and their local availability. */
	harnesses?: HarnessInfo[];
	/** Persisted default harness selected by the user. */
	defaultHarness?: HarnessId;
}

/** A discovered local installation. Only its opaque id is accepted for reads and deletion. */
export interface SkillSummary {
	id: string;
	name: string;
	description: string;
	path: string;
	scope: "user" | "shared" | "project";
	kind: "directory" | "file" | "link";
}

export interface SkillPreview {
	content: string;
	truncated: boolean;
}

// ---------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------

/** The two transports pi connects to; the legacy SSE transport is not offered. */
export type McpTransport = "stdio" | "http";

/**
 * How the model reaches a server's tools. `codemode` is pi's default: tools are
 * callable from codemode scripts but not declared to the model. `deferred`
 * lets `tool_search` load them, `direct` declares them like built-in tools, and
 * `hidden` registers them without a way to reach them.
 */
export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";

/**
 * One entry of pi's user-level `mcp.json`, reduced to the fields the settings
 * form edits. Unknown fields (exposure, oauth, …) stay in the file and are
 * preserved by the main process when the entry is saved again.
 */
export interface McpServerSummary {
	name: string;
	enabled: boolean;
	transport: McpTransport;
	exposure: McpExposure;
	/** Per-tool overrides; keys are exact tool names or `*` patterns. */
	toolExposure?: Record<string, McpExposure>;
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
	url?: string;
	headers?: Record<string, string>;
	timeout?: number;
	description?: string;
}

/** The user-level MCP configuration of the active agent. */
export interface McpConfig {
	/** `mcp.json` on this machine, or on the host of a remote agent. */
	path: string;
	/** False before the first server is saved; pi then has no file to read. */
	exists: boolean;
	servers: McpServerSummary[];
}

/** A server the settings dialog creates or updates. */
export interface McpServerInput {
	/** Present when editing, so renaming moves the entry instead of duplicating it. */
	previousName?: string;
	name: string;
	/** Omitted when the form did not touch it, so an edit keeps the list switch's state. */
	enabled?: boolean;
	transport: McpTransport;
	/** Omitted keeps the entry's current mode when editing. */
	exposure?: McpExposure;
	toolExposure?: Record<string, McpExposure>;
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
	url?: string;
	headers?: Record<string, string>;
	description?: string;
}

// ---------------------------------------------------------------------------
// Model providers
// ---------------------------------------------------------------------------

/**
 * The wire protocols `models.json` can describe without a provider extension.
 * `bedrock-converse-stream` and the other cloud-native ones are left out: they
 * authenticate through their own SDKs, not through an endpoint a user types in.
 */
export type ModelApi = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";

/** One model entry of a provider in `models.json`. */
export interface ProviderModelSummary {
	id: string;
	name?: string;
	reasoning: boolean;
	input: string[];
	contextWindow?: number;
	maxTokens?: number;
	/**
	 * Where a fetched row's specs came from: pi's own catalog, or the endpoint's
	 * bare listing. Absent for saved providers, whose numbers the user owns.
	 */
	source?: "catalog" | "endpoint";
}

/**
 * One provider of pi's user-level `models.json`, reduced to the fields the
 * settings form edits. Everything else in the entry (`cost`, `compat`,
 * `thinkingLevelMap`, `modelOverrides`, …) stays in the file untouched.
 */
export interface ModelProviderSummary {
	/** Key in `providers`; built-in ids change a built-in provider instead of adding one. */
	id: string;
	name?: string;
	baseUrl: string;
	api: ModelApi;
	/** Whether `pi` sends the key as `Authorization: Bearer` instead of its API's own header. */
	authHeader: boolean;
	/** Whether `auth.json` holds a key for this provider; the value never crosses IPC. */
	hasKey: boolean;
	models: ProviderModelSummary[];
}

/** How pi stores the credential of a built-in provider. */
export type BuiltinProviderAuth = "oauth" | "api_key";

/**
 * A built-in provider pi ships that has a credential in `auth.json`. These are
 * configured through pi's CLI (login/OAuth or an API key), not `models.json`, so
 * the settings screen lists them in their own tab instead of mixing them with
 * custom endpoints.
 */
export interface BuiltinProviderSummary {
	id: string;
	name?: string;
	baseUrl: string;
	api: string;
	auth: BuiltinProviderAuth;
	models: ProviderModelSummary[];
}

/**
 * A model named by provider and id, the pair pi stores as its default. It has no
 * specs of its own: the default may name a built-in provider that `models.json`
 * does not describe, so the reference is all that is safe to promise.
 */
export interface DefaultModel {
	provider: string;
	id: string;
}

/** The user-level model configuration of the active agent. */
export interface ModelProviderConfig {
	/** `models.json` on this machine, or on the host of a remote agent. */
	path: string;
	/** False before the first provider is saved; pi then has no file to read. */
	exists: boolean;
	providers: ModelProviderSummary[];
	/**
	 * pi's saved default (`defaultProvider` + `defaultModel` in `settings.json`),
	 * which every new session starts with. Absent when pi has none and picks the
	 * first model it has a key for.
	 */
	defaultModel?: DefaultModel;
	/**
	 * pi's `enabledModels` patterns (`settings.json`), used for startup selection
	 * and Ctrl+P cycling. Absent when every available model is in scope.
	 */
	enabledModels?: string[];
	/** The `settings.json` the default is written to, beside `models.json`. */
	settingsPath: string;
}

/** A provider the settings dialog creates or updates. */
export interface ModelProviderInput {
	/** Present when editing, so renaming moves the entry instead of duplicating it. */
	previousId?: string;
	id: string;
	name?: string;
	baseUrl: string;
	api: ModelApi;
	/**
	 * Whether to send the key as `Authorization: Bearer`. Only meaningful for an
	 * Anthropic-shaped endpoint; the OpenAI APIs take the key in their own header.
	 */
	authHeader?: boolean;
	/**
	 * A literal key is written to `auth.json`, never to `models.json`; an `$NAME`
	 * or `!command` value stays in the document. Empty keeps the stored key.
	 */
	apiKey?: string;
	models: ProviderModelInput[];
}

export interface ProviderModelInput {
	id: string;
	name?: string;
	reasoning?: boolean;
	input?: string[];
	contextWindow?: number;
	maxTokens?: number;
}

/**
 * A request to list the models an endpoint serves, without saving anything.
 * The form sends its current fields so a key typed but not yet saved can
 * authenticate the request; stored and configured keys are resolved by the
 * main process and never cross IPC.
 */
export interface ProviderCatalogInput {
	/** The provider being edited, whose stored key may authenticate the request. */
	providerId?: string;
	baseUrl: string;
	api: ModelApi;
	/**
	 * An explicit listing location, for an endpoint that serves chat and its
	 * catalog under different prefixes. Listing is not part of any supported
	 * protocol, so this is data the user supplies rather than an adapter.
	 */
	catalogUrl?: string;
	authHeader?: boolean;
	/** A key typed in the form; empty falls back to the stored or configured one. */
	apiKey?: string;
}

/** The answer to a catalog request: the chat models, and what was left out. */
export interface ProviderCatalog {
	models: ProviderModelSummary[];
	/** Image, speech and video models the listing mixed in; pi cannot chat with them. */
	skipped: number;
	/** False when pi's catalog could not be read, so no specs could be filled in. */
	catalog: boolean;
}

// ---------------------------------------------------------------------------
// Files panel
// ---------------------------------------------------------------------------

/** One row of the file tree. `path` is absolute, so clicks never re-resolve. */
export interface FileEntry {
	name: string;
	path: string;
	isDirectory: boolean;
}

/** Subfolders and files of one directory of the open workspace. */
export interface FileListing {
	/** The directory that was listed (absolute). */
	cwd: string;
	entries: FileEntry[];
	/** More entries exist than were listed. */
	truncated: boolean;
}

/** One workspace-wide file search match. */
export interface FileSearchEntry extends FileEntry {
	/** Workspace-relative path with forward slashes. */
	relativePath: string;
}

/** Ranked file matches for a workspace query. */
export interface FileSearchResult {
	query: string;
	entries: FileSearchEntry[];
	/** True when either the walk cap or result limit was reached. */
	truncated: boolean;
}

/**
 * What the file viewer shows for a requested path.
 *
 * `text` carries plain content plus a highlight.js language name; the renderer
 * does the highlighting so the big grammar stays out of the main process.
 */
export type FilePreview =
	| {
			kind: "text";
			path: string;
			content: string;
			/** highlight.js language registered in the renderer, when known. */
			language?: string;
			/** Total size in bytes; larger than the returned content means cut off. */
			size: number;
			truncated: boolean;
			/** SHA-256 hex digest of the full file when not truncated. */
			rev?: string;
	  }
	| { kind: "image"; path: string; dataUrl: string; size: number }
	| { kind: "audio"; path: string; dataUrl: string; size: number }
	| { kind: "binary"; path: string; size: number }
	| { kind: "too-large"; path: string; size: number };

/** Optional optimistic-concurrency controls for `pi:files-save`. */
export interface FileSaveOptions {
	expectedRev?: string;
	force?: boolean;
	createIfMissing?: boolean;
}

/** Result of saving a file: fresh preview, conflict snapshot, or deleted marker. */
export type FileSaveResult =
	FilePreview | { kind: "conflict"; path: string; current: FilePreview } | { kind: "deleted"; path: string };

// ---------------------------------------------------------------------------
// Git panel
// ---------------------------------------------------------------------------

/** Porcelain status of one file, reduced to what a changes list can show. */
export type GitChangeStatus = "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflicted";

/** One changed file of the open workspace's repository. */
export interface GitChange {
	/** Repository-root-relative path with forward slashes, as git spells it. */
	path: string;
	/** Previous path of a renamed file, in the same spelling. */
	oldPath?: string;
	/** The change is in the index (already `git add`ed). */
	staged: boolean;
	/** The change is in the worktree (not staged, or staged and edited again). */
	unstaged: boolean;
	status: GitChangeStatus;
	/**
	 * Lines added against HEAD, as `git diff --numstat` counts them. Absent when
	 * git has no line counts for the file: a binary change, or an untracked file
	 * the panel declined to read.
	 */
	additions?: number;
	/** Lines deleted against HEAD; present exactly when `additions` is. */
	deletions?: number;
}

/** Full picture of the open workspace's repository, or `null` when none. */
export interface GitStatus {
	/** Repository toplevel; the workspace may sit in a subfolder of it. */
	root: string;
	/** Current branch; absent when HEAD is detached. */
	branch?: string;
	/** Commits ahead of the upstream tracking branch, when > 0. */
	ahead?: number;
	/** Commits behind the upstream tracking branch, when > 0. */
	behind?: number;
	changes: GitChange[];
}

/** Unified diff of one file, as `git diff` prints it. */
export interface GitDiff {
	path: string;
	/** Empty when the file has no differences against the compared tree. */
	diff: string;
	/** True when the diff was cut off because it exceeded the size cap. */
	truncated: boolean;
}

/** Page through matching commits in HEAD history. Offset counts matches, not revisions. */
export interface GitLogSearch {
	query: string;
	offset: number;
	limit: number;
}

/** One commit of the open workspace's repository, reduced to a list row. */
export interface GitCommit {
	/** Full object name; the id a `gitShow` call names. */
	hash: string;
	/** Abbreviated hash, as git prints it for this repository. */
	shortHash: string;
	/** First line of the commit message; empty when the message has none. */
	subject: string;
	/** Author name, not the committer's. */
	author: string;
	/** Author date in ISO 8601, in the author's own timezone. */
	date: string;
}

/** One commit's own diff, shown in the main area like a file comparison. */
export interface GitCommitDiff {
	/** The commit the diff belongs to. */
	hash: string;
	/** Unified diff against the first parent; empty for an empty commit. */
	diff: string;
	/** True when the diff was cut off because it exceeded the size cap. */
	truncated: boolean;
}

/** Local branches of the open workspace's repository. */
export interface GitBranches {
	/** The checked-out branch; absent when HEAD is detached. */
	current?: string;
	/** Every local branch, the current one first, the rest alphabetically. */
	branches: string[];
}

/**
 * Branch switches keep errors on the wire as data: `git switch` fails for
 * ordinary reasons (uncommitted changes, another worktree), and the renderer
 * shows the reason next to the list instead of an IPC error wrapper.
 */
export type BranchCheckoutResult = { ok: true } | { ok: false; error: string };

/** Outcome of a native stage, unstage, or discard operation. */
export type GitActionResult = { ok: true } | { ok: false; error: string };

/** Outcome of a native git push operation. */
export type GitPushResult =
	{ kind: "pushed" } | { kind: "skipped" } | { kind: "notRequested" } | { kind: "failed"; error: string };

/** Outcome of a native git commit (and optional push) operation. */
export type GitCommitResult =
	| { ok: true; message: string; push: GitPushResult }
	| { ok: false; reason: "notARepository" | "noChanges" | "conflicted" | "commitFailed"; error?: string };

/** Content of an OS notification (title plus one line of body text). */
export interface SystemNotification {
	sessionKey?: string;
	sessionPath?: string;
	cwd?: string;
	title: string;
	body: string;
}

/**
 * One completed line pi (or a server it owns) wrote to stderr while running.
 * Forwarded live: without it, an upstream failure a healthy process prints on
 * stderr is only ever seen as the tail of a later crash report.
 */
export interface StderrLine {
	/** The process that wrote it; stderr is per-session like events. */
	sessionKey: string;
	sessionPath?: string;
	line: string;
}

export interface TranscriptPage {
	messages: TranscriptMessage[];
	offset: number;
	total: number;
	hasMore: boolean;
}

export interface RemoteConfigPatch {
	enabled?: boolean;
	hostName?: string;
	lanPort?: number;
	relayUrl?: string;
	relaySecret?: string;
	keepAliveInBackground?: boolean;
}

export interface RemotePairedDevice {
	deviceId: string;
	deviceName: string;
	devicePub: string;
	pairedAt: number;
}

export interface RemoteActiveConnection {
	connId: string;
	deviceId: string;
	deviceName: string;
	transport: "lan" | "relay" | string;
	connectedAt: number;
}

export interface RemotePairingInfo {
	uri: string;
	svg: string;
	expiresAt: number;
	lan: string[];
}

export interface RemoteStatus {
	enabled: boolean;
	hostId: string;
	hostName: string;
	lanPort: number;
	lanRunning: boolean;
	lan: string[];
	relayUrl: string;
	hasRelaySecret: boolean;
	relayState: "offline" | "connecting" | "connected" | "error" | string;
	relayError?: string | null;
	keepAliveInBackground: boolean;
	devices: RemotePairedDevice[];
	activeConnections: RemoteActiveConnection[];
	pairing?: RemotePairingInfo | null;
}

export interface PiBridge {
	getRemoteStatus(): Promise<RemoteStatus>;
	configureRemote(patch: RemoteConfigPatch): Promise<RemoteStatus>;
	createRemotePairing(): Promise<RemotePairingInfo>;
	revokeRemoteDevice(deviceId: string): Promise<RemoteStatus>;
	onRemoteChanged(listener: (status: RemoteStatus) => void): () => void;
	openKernelConfigFolder(id: KernelId): Promise<void>;
	addKernel(id: KernelId): Promise<KernelAddResult>;
	checkKernelUpdates(): Promise<KernelUpdate[]>;
	installKernelUpdate(id: KernelId, automatic: boolean): Promise<KernelInstallResult>;
	onEvent(listener: (event: AgentEvent) => void): () => void;
	onStatus(listener: (payload: PiStatusPayload) => void): () => void;
	onExtensionUi(listener: (request: ExtensionUiRequest) => void): () => void;
	onStderr(listener: (line: StderrLine) => void): () => void;
	/** Another view of this app moved the shared agent to a session. */
	onSessionOpen(listener: (payload: PiStatusPayload) => void): () => void;
	/** A second launch brought back a desktop window previously closed to the background. */
	onRelaunch?(listener: (session: StartupSession | null) => void): () => void;
	/** A session file changed outside the live event stream (archive, delete, rename). */
	onSessionsChanged(listener: (payload: SessionsChangedPayload) => void): () => void;
	/** The appearance was changed by another view of this app. */
	onUiSettings(listener: (settings: UiSettings) => void): () => void;
	/** Another view switched the agent to a different workspace. */
	onBootstrapChanged(listener: (bootstrap: BootstrapPayload) => void): () => void;

	getBootstrap(): Promise<BootstrapPayload>;
	getUiSettings(): Promise<UiSettings>;
	setUiSettings(patch: Partial<UiSettings>): Promise<UiSettings>;
	getProjectTrust(cwd: string): Promise<ProjectTrustState>;
	setProjectTrust(cwd: string, decision: boolean | null): Promise<boolean | null>;
	/** Subfolders of the typed path, or the folders that complete it. */
	browseWorkspace(input: string): Promise<WorkspaceBrowse>;
	/** Folders the switcher offers, newest first. */
	listWorkspaces(): Promise<string[]>;
	/** Drops a folder from that list and returns what is left of it. */
	forgetWorkspace(path: string): Promise<string[]>;
	/** Resolves `~`, `..` and relative paths against the open workspace. */
	resolveWorkspace(input: string): Promise<WorkspaceResolution>;
	/** Folders the app keeps open at once, in the order they were opened. */
	openWorkspaces(): Promise<OpenWorkspace[]>;
	/** Opens a folder alongside the others; the answer is the new list. */
	addWorkspace(cwd: string): Promise<OpenWorkspace[]>;
	/** Drops a folder from that list; idle processes of it are stopped. */
	closeWorkspace(key: string): Promise<OpenWorkspace[]>;
	/** Saves a new display order for the open folders and returns the authoritative list. */
	reorderWorkspaces(order: string[]): Promise<OpenWorkspace[]>;
	openPath(target: string): Promise<void>;
	/** Shows an OS notification; clicking it brings the window back. */
	notify(payload: SystemNotification): Promise<void>;
	/** Reports a window-level failure for the on-disk error log; fire-and-forget. */
	reportRendererError(message: string, stack?: string): void;

	start(options: StartOptions): Promise<PiStatusPayload>;
	/** Boots the process behind a deferred open, if one is still dormant. */
	wake(): Promise<boolean>;
	/** Re-read pi configuration and replace only the current idle child. */
	restartAgent(sessionKey: string): Promise<PiStatusPayload>;
	/** Continues runs the last app process left unfinished; called once at launch. */
	resumeInterrupted(): Promise<void>;
	/** Reads the signed release feed and compares it with this desktop app. */
	checkAppUpdate(): Promise<AppUpdateCheckResult>;
	/** Downloads, verifies and installs the newest PiDesk package. */
	installAppUpdate(): Promise<AppUpdateInstallResult>;
	/** Relaunches the installed PiDesk build, with or without a preceding update. */
	restartForUpdate(): Promise<void>;

	listSkills(kernel: KernelId, cwd: string): Promise<SkillSummary[]>;
	readSkill(kernel: KernelId, cwd: string, id: string): Promise<SkillPreview>;
	deleteSkill(kernel: KernelId, cwd: string, id: string): Promise<void>;

	/** User-level MCP servers of the active or selected agent. */
	listMcpServers(harnessId?: HarnessId): Promise<McpConfig>;
	/** Adds an MCP server, or updates and optionally renames one. */
	saveMcpServer(input: McpServerInput, harnessId?: HarnessId): Promise<McpConfig>;
	deleteMcpServer(name: string, harnessId?: HarnessId): Promise<McpConfig>;
	/** Keeps the entry but stops pi from connecting to it. */
	setMcpServerEnabled(name: string, enabled: boolean, harnessId?: HarnessId): Promise<McpConfig>;

	/** User-level model providers of the active or selected agent. */
	listModelProviders(harnessId?: HarnessId): Promise<ModelProviderConfig>;
	/** Built-in providers of pi that have a stored credential (CLI/OAuth login). */
	listBuiltinProviders(harnessId?: HarnessId): Promise<BuiltinProviderSummary[]>;
	/**
	 * Adds or updates a provider. A saved change restarts the pi processes that are
	 * idle so the new endpoint is live; a run in flight keeps its process and picks
	 * the change up on its next start.
	 */
	saveModelProvider(input: ModelProviderInput, harnessId?: HarnessId): Promise<ModelProviderConfig>;
	deleteModelProvider(id: string, harnessId?: HarnessId): Promise<ModelProviderConfig>;
	/**
	 * Saves the model new sessions start with, or clears it with `null`. Only
	 * `settings.json` changes, so the open session keeps its model and its run.
	 */
	setDefaultModel(model: DefaultModel | null, harnessId?: HarnessId): Promise<ModelProviderConfig>;
	/** Lists the models the endpoint serves, so the form can fill them in. */
	fetchProviderModels(input: ProviderCatalogInput, harnessId?: HarnessId): Promise<ProviderCatalog>;

	prompt(payload: SendPromptPayload): Promise<PromptAccepted>;
	steer(message: string, images?: ImageContent[]): Promise<"queued" | "handled" | "steered">;
	/** Queues a message to run once the current one finishes (pi's `follow_up`). */
	followUp(message: string, images?: ImageContent[]): Promise<"queued" | "handled">;
	/** Drops every queued steering/follow-up message and returns their text. */
	clearQueue(): Promise<{ steering: string[]; followUp: string[] }>;
	abort(): Promise<void>;

	getMessages(sessionKey: string): Promise<TranscriptMessage[]>;
	getMessagesPage?(sessionKey: string, before: number, limit?: number): Promise<TranscriptPage>;
	getAvailableModels(): Promise<ModelSummary[]>;
	getModelFavorites(sessionKey: string): Promise<string[]>;
	setModelFavorite(sessionKey: string, model: DefaultModel, enabled: boolean): Promise<string[]>;
	setModel(provider: string, modelId: string): Promise<void>;
	cycleModel(): Promise<{ provider: string; id: string } | null>;
	getAvailableThinkingLevels(): Promise<ThinkingLevel[]>;
	setThinkingLevel(level: ThinkingLevel): Promise<void>;
	cycleThinkingLevel(): Promise<ThinkingLevel | null>;

	/** Lists curated built-in harnesses and their availability on this machine. */
	listHarnesses?(): Promise<HarnessInfo[]>;
	/** Updates a harness dynamic config option (mode, thinking, effort, etc.). */
	setConfigOption?(optionId: string, value: string): Promise<HarnessConfigOption[]>;

	/** Opens a new session in `cwd` (the open workspace when omitted). */
	newSession(cwd?: string, harnessId?: HarnessId): Promise<PiStatusPayload>;
	switchSession(sessionPath: string, cwd?: string, hasTranscript?: boolean): Promise<PiStatusPayload>;
	/**
	 * Boots a process for one session without moving the shared agent's active
	 * session. A split pane watches that process while the main column keeps the
	 * conversation the user was reading.
	 */
	openBackground(sessionPath: string, cwd?: string, hasTranscript?: boolean): Promise<PiStatusPayload>;
	/** Processes the split panes need kept alive past the background grace period. */
	retainSessions(keys: string[]): Promise<void>;
	/** Reads a session's state through its own process when one is live. */
	getState(sessionPath?: string): Promise<SessionState>;
	listSessions(cwd: string): Promise<SessionSummary[]>;
	/** Sessions the user put away for this workspace. */
	listArchivedSessions(cwd: string): Promise<SessionSummary[]>;
	/** Saved messages for a read-only preview, without activating the session. */
	readSessionMessages(path: string): Promise<TranscriptMessage[]>;
	/** Moves sessions out of the sidebar list; open sessions are refused. */
	archiveSessions(paths: string[]): Promise<MoveSessionsResult>;
	/** Moves archived sessions back into the sidebar list. */
	restoreSessions(paths: string[]): Promise<MoveSessionsResult>;
	/** Session pi has open even before its file exists on disk. */
	getLiveSession(): Promise<LiveSession | undefined>;
	/** Every session with a live pi process, including background runs. */
	getLiveSessions(): Promise<LiveSession[]>;
	deleteSessions(paths: string[]): Promise<DeleteSessionsResult>;
	getSessionStats(sessionKey?: string): Promise<SessionStats>;
	renameSession(path: string, name: string): Promise<void>;
	compact(customInstructions?: string): Promise<CompactOutcome>;
	/** User messages the active session can be forked from. */
	getForkMessages(): Promise<ForkMessage[]>;
	/** Forks the session from a previous user message; its text comes back for editing. */
	fork(entryId: string): Promise<ForkOutcome>;
	/**
	 * Takes one user message back: everything below it is cut from the session file,
	 * pi reloads, and the prompt (text and images) returns for editing. pi's RPC
	 * cannot move the leaf, so the cut happens on the file.
	 */
	revert(entryId: string): Promise<RevertOutcome>;
	/**
	 * The session's history as a tree of entries, for the open session or one file.
	 * A live pi process is authoritative for the current leaf; otherwise the file
	 * is read directly, which is also the only source for archived sessions.
	 */
	sessionTree(path?: string): Promise<SessionTreePayload>;
	/**
	 * The session's usage-bearing entries, grouped by the renderer into per-model
	 * cost. A live process answers with `get_entries`; a stored file is parsed.
	 */
	sessionUsage(path?: string): Promise<unknown[]>;

	respondExtensionUi(response: ExtensionUiResponse): void;

	/** Entries of one directory of `cwd` (`undefined` = its root). */
	listFiles(cwd: string, dir?: string): Promise<FileListing>;
	/** Workspace-wide file search (optional for older bridges and test stubs). */
	searchFiles?(cwd: string, query: string, limit?: number): Promise<FileSearchResult>;
	/** Content of a workspace file, reduced for display. */
	previewFile(cwd: string, path: string): Promise<FilePreview>;
	/** Open an assistant HTML link in a separate native WebView. */
	openHtmlPreview(cwd: string, path: string, suffix: string): Promise<void>;
	/** Writes an edited text file back with optional optimistic concurrency checks. */
	saveFile(cwd: string, path: string, content: string, options?: FileSaveOptions): Promise<FileSaveResult>;
	/** Repository status of `cwd`; `null` when it is not a worktree. */
	gitStatus(cwd: string): Promise<GitStatus | null>;
	/** Unified diff of one changed file, working tree (or index) against HEAD. */
	gitDiff(cwd: string, path: string): Promise<GitDiff>;
	/** Recent commits or a page of matching commits, newest first; `null` when `cwd` is not a worktree. */
	gitLog(cwd: string, search?: GitLogSearch): Promise<GitCommit[] | null>;
	/** Unified diff of one file within a commit, against that commit's first parent. */
	gitShow(cwd: string, hash: string, path: string): Promise<GitCommitDiff>;
	/** Files one commit changed; `null` when `cwd` is not a worktree. */
	gitCommitFiles(cwd: string, hash: string): Promise<GitChange[] | null>;
	/** Local branches of `cwd`; `null` when it is not a worktree. */
	gitBranches(cwd: string): Promise<GitBranches | null>;
	/** Checks out a local branch; the failure reason travels as data. */
	gitCheckout(cwd: string, branch: string): Promise<BranchCheckoutResult>;
	/** Commits staged (or all) changes natively and optionally pushes. */
	gitCommit(cwd: string, message?: string, push?: boolean): Promise<GitCommitResult>;
	/** Pushes the current branch to its remote natively. */
	gitPush(cwd: string): Promise<GitPushResult>;
	/** Stages one file or all changes when `path` is omitted. */
	gitStage(cwd: string, path?: string): Promise<GitActionResult>;
	/** Unstages one file or all changes when `path` is omitted. */
	gitUnstage(cwd: string, path?: string): Promise<GitActionResult>;
	/** Discards working-tree changes for one path. */
	gitDiscard(cwd: string, path: string): Promise<GitActionResult>;

	/**
	 * Copies text through the main process.
	 *
	 * The renderer cannot use `navigator.clipboard` here: the window is not a
	 * secure origin, and the phone's page is plain HTTP, so the write has to come
	 * from the process that owns the clipboard.
	 */
	copyText(text: string): Promise<void>;

	/**
	 * Enables or disables the window's edge-resize border. The renderer turns it
	 * off while a scrollbar is visible so dragging a thumb never resizes the
	 * frameless window; a no-op for a maximized window.
	 */
	setWindowResizable(resizable: boolean): Promise<void>;
}
