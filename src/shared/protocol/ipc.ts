/**
 * The IPC contract between the renderer bridge and the main process.
 *
 * Each channel declares its argument tuple and its result, so the renderer
 * bridge and the backend handlers are both checked against one definition
 * instead of relying on `as Promise<…>` casts.
 */
import type { HarnessConfigOption, HarnessId, HarnessInfo } from "../domain/harness";
import type { CompactOutcome } from "../domain/compaction";
import type { SessionTreeEntry } from "../domain/session-tree";
import type { UiSettings } from "../domain/settings";
import type {
	AppUpdateCheckResult,
	KernelId,
	KernelAddResult,
	KernelUpdate,
	KernelInstallResult,
	AppUpdateInstallResult,
	BootstrapPayload,
	BuiltinProviderSummary,
	BranchCheckoutResult,
	DefaultModel,
	DeleteSessionsResult,
	ExtensionUiResponse,
	FileListing,
	FilePreview,
	FileSaveOptions,
	FileSaveResult,
	FileSearchResult,
	ForkMessage,
	ForkOutcome,
	RevertOutcome,
	GitBranches,
	GitChange,
	GitCommit,
	GitCommitDiff,
	GitLogSearch,
	GitDiff,
	GitStatus,
	ImageContent,
	LiveSession,
	McpConfig,
	McpServerInput,
	ModelProviderConfig,
	ModelProviderInput,
	ModelSummary,
	ProviderCatalog,
	ProviderCatalogInput,
	MoveSessionsResult,
	OpenWorkspace,
	PiStatusPayload,
	ProjectTrustState,
	PromptAccepted,
	SessionState,
	SessionStats,
	SessionSummary,
	SkillPreview,
	SkillSummary,
	StartOptions,
	SystemNotification,
	ThinkingLevel,
	TranscriptMessage,
	TranscriptPage,
	WorkspaceBrowse,
	WorkspaceResolution,
	GitActionResult,
	GitCommitResult,
	GitPushResult,
	RemoteConfigPatch,
	RemotePairingInfo,
	RemoteStatus,
	SendPromptPayload,
} from "./types";

export interface PiInvokeMap {
	"pi:get-bootstrap": { args: []; result: BootstrapPayload };
	"pi:get-project-trust": { args: [cwd: string]; result: ProjectTrustState };
	"pi:set-project-trust": { args: [cwd: string, decision: boolean | null]; result: boolean | null };
	"pi:browse-workspace": { args: [input: string]; result: WorkspaceBrowse };
	"pi:list-workspaces": { args: []; result: string[] };
	"pi:forget-workspace": { args: [path: string]; result: string[] };
	"pi:resolve-workspace": { args: [input: string]; result: WorkspaceResolution };
	"pi:open-workspaces": { args: []; result: OpenWorkspace[] };
	"pi:workspace-add": { args: [cwd: string]; result: OpenWorkspace[] };
	"pi:workspace-close": { args: [key: string]; result: OpenWorkspace[] };
	"pi:workspace-reorder": { args: [order: string[]]; result: OpenWorkspace[] };
	"pi:open-path": { args: [target: string]; result: void };
	"pi:notify": { args: [payload: SystemNotification]; result: void };

	"pi:start": { args: [options: StartOptions]; result: PiStatusPayload };
	"pi:wake": { args: []; result: boolean };
	"pi:restart-agent": { args: [sessionKey: string]; result: PiStatusPayload };
	"pi:resume-interrupted": { args: []; result: void };
	"pi:kernel-open-config-folder": { args: [KernelId]; result: void };
	"pi:kernel-add": { args: [KernelId]; result: KernelAddResult };
	"pi:kernel-check": { args: []; result: KernelUpdate[] };
	"pi:kernel-install": { args: [KernelId, boolean]; result: KernelInstallResult };
	"pi:app-update-check": { args: []; result: AppUpdateCheckResult };
	"pi:app-update-install": { args: []; result: AppUpdateInstallResult };
	"pi:app-update-restart": { args: []; result: void };

	"pi:remote-status": { args: []; result: RemoteStatus };
	"pi:remote-configure": { args: [patch: RemoteConfigPatch]; result: RemoteStatus };
	"pi:remote-pair-create": { args: []; result: RemotePairingInfo };
	"pi:remote-device-revoke": { args: [deviceId: string]; result: RemoteStatus };

	"pi:skills-list": { args: [kernel: KernelId, cwd: string]; result: SkillSummary[] };
	"pi:skills-read": { args: [kernel: KernelId, cwd: string, id: string]; result: SkillPreview };
	"pi:skills-delete": { args: [kernel: KernelId, cwd: string, id: string]; result: void };

	"pi:mcp-list": { args: [harnessId?: HarnessId]; result: McpConfig };
	"pi:mcp-save": { args: [input: McpServerInput, harnessId?: HarnessId]; result: McpConfig };
	"pi:mcp-delete": { args: [name: string, harnessId?: HarnessId]; result: McpConfig };
	"pi:mcp-set-enabled": { args: [name: string, enabled: boolean, harnessId?: HarnessId]; result: McpConfig };

	"pi:model-providers-list": { args: [harnessId?: HarnessId]; result: ModelProviderConfig };
	"pi:model-builtin-providers": { args: [harnessId?: HarnessId]; result: BuiltinProviderSummary[] };
	"pi:model-provider-save": { args: [input: ModelProviderInput, harnessId?: HarnessId]; result: ModelProviderConfig };
	"pi:model-provider-delete": { args: [id: string, harnessId?: HarnessId]; result: ModelProviderConfig };
	"pi:model-provider-default": {
		args: [model: DefaultModel | null, harnessId?: HarnessId];
		result: ModelProviderConfig;
	};
	"pi:model-provider-catalog": { args: [input: ProviderCatalogInput, harnessId?: HarnessId]; result: ProviderCatalog };

	"pi:get-ui-settings": { args: []; result: UiSettings };
	"pi:set-ui-settings": { args: [patch: Partial<UiSettings>]; result: UiSettings };

	"pi:prompt": { args: [payload: SendPromptPayload]; result: PromptAccepted };
	"pi:steer": { args: [message: string, images?: ImageContent[]]; result: "queued" | "handled" | "steered" };
	"pi:follow-up": { args: [message: string, images?: ImageContent[]]; result: "queued" | "handled" };
	"pi:clear-queue": { args: []; result: { steering: string[]; followUp: string[] } };
	"pi:abort": { args: []; result: void };

	"pi:get-state": { args: [sessionPath?: string]; result: SessionState };
	"pi:get-messages": { args: [sessionKey: string]; result: TranscriptMessage[] };
	"pi:get-messages-page": { args: [sessionKey: string, before: number, limit?: number]; result: TranscriptPage };
	"pi:get-models": { args: []; result: ModelSummary[] };
	"pi:get-model-favorites": { args: [sessionKey: string]; result: string[] };
	"pi:set-model-favorite": { args: [sessionKey: string, model: DefaultModel, enabled: boolean]; result: string[] };
	"pi:set-model": { args: [provider: string, modelId: string]; result: void };
	"pi:cycle-model": { args: []; result: { provider: string; id: string } | null };
	"pi:get-thinking-levels": { args: []; result: ThinkingLevel[] };
	"pi:set-thinking-level": { args: [level: ThinkingLevel]; result: void };
	"pi:cycle-thinking-level": { args: []; result: ThinkingLevel | null };
	"pi:list-harnesses": { args: []; result: HarnessInfo[] };
	"pi:set-config-option": { args: [optionId: string, value: string]; result: HarnessConfigOption[] };

	"pi:new-session": { args: [cwd?: string, harnessId?: HarnessId]; result: PiStatusPayload };
	"pi:switch-session": { args: [path: string, cwd?: string, hasTranscript?: boolean]; result: PiStatusPayload };
	"pi:open-background": { args: [path: string, cwd?: string, hasTranscript?: boolean]; result: PiStatusPayload };
	"pi:retain-sessions": { args: [keys: string[]]; result: void };
	"pi:list-sessions": { args: [cwd: string]; result: SessionSummary[] };
	"pi:list-archived-sessions": { args: [cwd: string]; result: SessionSummary[] };
	"pi:session-messages": { args: [path: string]; result: TranscriptMessage[] };
	"pi:archive-sessions": { args: [paths: string[]]; result: MoveSessionsResult };
	"pi:restore-sessions": { args: [paths: string[]]; result: MoveSessionsResult };
	"pi:live-session": { args: []; result: LiveSession | undefined };
	"pi:live-sessions": { args: []; result: LiveSession[] };
	"pi:delete-sessions": { args: [paths: string[]]; result: DeleteSessionsResult };
	"pi:get-stats": { args: [sessionKey?: string]; result: SessionStats };
	"pi:rename-session": { args: [path: string, name: string]; result: void };
	"pi:compact": { args: [instructions?: string]; result: CompactOutcome };
	"pi:get-fork-messages": { args: []; result: ForkMessage[] };
	"pi:fork": { args: [entryId: string]; result: ForkOutcome };
	/**
	 * Takes one user message back out of the conversation: the session file is cut
	 * below it and pi reloads, so the answer carries the prompt for the composer.
	 * An extension that vetoes the reload surfaces as a rejected promise.
	 */
	"pi:revert": { args: [entryId: string]; result: RevertOutcome };
	"pi:session-tree": {
		args: [path?: string];
		result: { sessionPath?: string; entries: SessionTreeEntry[]; leafId: string | null };
	};
	"pi:session-usage": { args: [path?: string]; result: unknown[] };

	"pi:files-list": { args: [cwd: string, dir?: string]; result: FileListing };
	"pi:files-search": { args: [cwd: string, query: string, limit?: number]; result: FileSearchResult };
	"pi:files-preview": { args: [cwd: string, path: string]; result: FilePreview };
	"pi:html-preview": { args: [cwd: string, path: string, suffix: string]; result: void };
	"pi:files-save": {
		args: [cwd: string, path: string, content: string, options?: FileSaveOptions];
		result: FileSaveResult;
	};
	"pi:git-status": { args: [cwd: string]; result: GitStatus | null };
	"pi:git-diff": { args: [cwd: string, path: string]; result: GitDiff };
	"pi:git-log": { args: [cwd: string, search?: GitLogSearch]; result: GitCommit[] | null };
	"pi:git-show": { args: [cwd: string, hash: string, path: string]; result: GitCommitDiff };
	"pi:git-commit-files": { args: [cwd: string, hash: string]; result: GitChange[] | null };
	"pi:git-branches": { args: [cwd: string]; result: GitBranches | null };
	"pi:git-checkout": { args: [cwd: string, branch: string]; result: BranchCheckoutResult };
	"pi:git-commit": { args: [cwd: string, message?: string, push?: boolean]; result: GitCommitResult };
	"pi:git-push": { args: [cwd: string]; result: GitPushResult };
	"pi:git-stage": { args: [cwd: string, path?: string]; result: GitActionResult };
	"pi:git-unstage": { args: [cwd: string, path?: string]; result: GitActionResult };
	"pi:git-discard": { args: [cwd: string, path: string]; result: GitActionResult };

	/** Puts text on the desktop clipboard; the renderer has no other way to do it. */
	"app:copy-text": { args: [text: string]; result: void };
}

/** Fire-and-forget channels (renderer → main). */
export interface PiSendMap {
	"pi:extension-ui-response": [response: ExtensionUiResponse];
	/** A window-level failure, reported for the on-disk error log. */
	"app:renderer-error": [message: string, stack?: string];
}
