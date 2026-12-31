import { buildSessionTree } from "@shared/domain/session-tree";
import type { DesktopFrame } from "@shared/protocol/desktop";
import type { PiInvokeMap, PiSendMap } from "@shared/protocol/ipc";
import type {
	AgentEvent,
	BootstrapPayload,
	ExtensionUiRequest,
	PiBridge,
	PiStatusPayload,
	RemoteStatus,
	SessionsChangedPayload,
	StartupSession,
	StderrLine,
} from "@shared/protocol/types";
import type { UiSettings } from "@shared/domain/settings";
import { t } from "../i18n";

interface Channel {
	onmessage: (frame: DesktopFrame) => void;
}

/** Clipboard and local picker access never enter the shared JSON dispatch. */
export interface TauriCore {
	Channel: new () => Channel;
	invoke(
		command: "connect" | "dispatch" | "paste_image" | "pick_attachments" | "take_attachment" | "history_content",
		args: Record<string, unknown>,
	): Promise<unknown>;
}

interface NativeWindow {
	minimize(): Promise<void>;
	toggleMaximize(): Promise<void>;
	isMaximized(): Promise<boolean>;
	setResizable(resizable: boolean): Promise<void>;
	close(): Promise<void>;
}

interface TauriApi {
	core: TauriCore;
	window: { getCurrentWindow(): NativeWindow };
}

function tauriApi(): TauriApi | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as Window & { __TAURI__?: TauriApi }).__TAURI__;
}

export function tauriCore(): TauriCore | undefined {
	return tauriApi()?.core;
}

export function tauriWindow(): NativeWindow | undefined {
	return tauriApi()?.window.getCurrentWindow();
}

interface Request {
	resolve(value: unknown): void;
	reject(error: Error): void;
}

/** Trim every trailing optional `undefined` without dropping intentional nulls. */
function trimTrailingUndefined(args: readonly unknown[]): unknown[] {
	let end = args.length;
	while (end > 0 && args[end - 1] === undefined) end -= 1;
	return end === args.length ? [...args] : args.slice(0, end);
}

export class TauriTransport {
	private readonly ready: Promise<void>;
	private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
	private readonly pending = new Map<string, Request>();
	private readonly page = crypto.getRandomValues(new Uint32Array(2)).join("-");
	private next = 0;
	private failure?: Error;

	constructor(private readonly core: TauriCore) {
		const events = new core.Channel();
		events.onmessage = (frame) => {
			if (frame.kind === "closed") {
				this.disconnect(new Error(t("status.serviceStopped")));
			} else if (frame.kind === "event") {
				this.listeners.get(frame.channel)?.forEach((listener) => listener(frame.payload));
			} else {
				const request = this.pending.get(frame.id);
				if (!request) return;
				this.pending.delete(frame.id);
				if (frame.error !== undefined) request.reject(new Error(frame.error));
				else request.resolve(frame.data);
			}
		};
		// Register the event channel before the first request, including bootstrap.
		this.ready = core.invoke("connect", { events }).then(
			() => {},
			(reason: unknown) => this.disconnect(new Error(String(reason))),
		);
	}

	private disconnect(error: Error): void {
		this.failure = error;
		for (const request of this.pending.values()) request.reject(error);
		this.pending.clear();
	}

	async request<C extends keyof PiInvokeMap>(
		channel: C,
		args: PiInvokeMap[C]["args"],
	): Promise<PiInvokeMap[C]["result"]> {
		await this.ready;
		if (this.failure) throw this.failure;
		const id = `${this.page}-${++this.next}`;
		return new Promise<PiInvokeMap[C]["result"]>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
			const values = trimTrailingUndefined(args);
			void this.core.invoke("dispatch", { frame: { channel, args: values, id } }).catch((reason: unknown) => {
				this.pending.delete(id);
				reject(new Error(String(reason)));
			});
		});
	}

	send<C extends keyof PiSendMap>(channel: C, args: PiSendMap[C]): void {
		void this.ready.then(() => {
			if (!this.failure) void this.core.invoke("dispatch", { frame: { channel, args } }).catch(console.error);
		});
	}

	subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
		const set = this.listeners.get(channel) ?? new Set<(value: unknown) => void>();
		this.listeners.set(channel, set);
		const handler = listener as (payload: unknown) => void;
		set.add(handler);
		return () => set.delete(handler);
	}
}

/** Maps the Tauri JSON-RPC transport onto the renderer's `PiBridge` contract. */
export function createTauriBridge(
	transport: Pick<TauriTransport, "request" | "send" | "subscribe">,
	setWindowResizable: (resizable: boolean) => Promise<void> = () => Promise.resolve(),
): PiBridge {
	const invoke =
		<C extends keyof PiInvokeMap>(channel: C) =>
		(...args: PiInvokeMap[C]["args"]): Promise<PiInvokeMap[C]["result"]> =>
			transport.request(channel, args);
	const send =
		<C extends keyof PiSendMap>(channel: C) =>
		(...args: PiSendMap[C]): void =>
			transport.send(channel, args);

	return {
		onEvent: (listener: (event: AgentEvent) => void) =>
			transport.subscribe<AgentEvent[]>("pi:event", (batch) => {
				for (const event of batch) listener(event);
			}),
		onStatus: (listener: (payload: PiStatusPayload) => void) =>
			transport.subscribe<PiStatusPayload>("pi:status", listener),
		onStderr: (listener: (line: StderrLine) => void) => transport.subscribe<StderrLine>("pi:stderr", listener),
		onExtensionUi: (listener: (request: ExtensionUiRequest) => void) =>
			transport.subscribe<ExtensionUiRequest>("pi:extension-ui", listener),
		onSessionOpen: (listener: (payload: PiStatusPayload) => void) =>
			transport.subscribe<PiStatusPayload>("pi:session-open", listener),
		onRelaunch: (listener) => transport.subscribe<StartupSession | null>("pi:relaunch", listener),
		onSessionsChanged: (listener: (payload: SessionsChangedPayload) => void) =>
			transport.subscribe<SessionsChangedPayload>("pi:sessions-changed", listener),
		onUiSettings: (listener: (settings: UiSettings) => void) =>
			transport.subscribe<UiSettings>("pi:ui-settings", listener),
		onBootstrapChanged: (listener: (bootstrap: BootstrapPayload) => void) =>
			transport.subscribe<BootstrapPayload>("pi:bootstrap-changed", listener),
		onRemoteChanged: (listener: (status: RemoteStatus) => void) =>
			transport.subscribe<RemoteStatus>("pi:remote-changed", listener),

		getRemoteStatus: invoke("pi:remote-status"),
		configureRemote: invoke("pi:remote-configure"),
		createRemotePairing: invoke("pi:remote-pair-create"),
		revokeRemoteDevice: invoke("pi:remote-device-revoke"),

		getBootstrap: invoke("pi:get-bootstrap"),
		getUiSettings: invoke("pi:get-ui-settings"),
		setUiSettings: invoke("pi:set-ui-settings"),
		getProjectTrust: invoke("pi:get-project-trust"),
		setProjectTrust: invoke("pi:set-project-trust"),
		browseWorkspace: invoke("pi:browse-workspace"),
		listWorkspaces: invoke("pi:list-workspaces"),
		forgetWorkspace: invoke("pi:forget-workspace"),
		resolveWorkspace: invoke("pi:resolve-workspace"),
		openWorkspaces: invoke("pi:open-workspaces"),
		addWorkspace: invoke("pi:workspace-add"),
		closeWorkspace: invoke("pi:workspace-close"),
		reorderWorkspaces: invoke("pi:workspace-reorder"),
		openPath: invoke("pi:open-path"),
		notify: invoke("pi:notify"),
		reportRendererError: send("app:renderer-error"),

		start: invoke("pi:start"),
		wake: invoke("pi:wake"),
		restartAgent: invoke("pi:restart-agent"),
		resumeInterrupted: invoke("pi:resume-interrupted"),
		openKernelConfigFolder: invoke("pi:kernel-open-config-folder"),
		addKernel: invoke("pi:kernel-add"),
		checkKernelUpdates: invoke("pi:kernel-check"),
		installKernelUpdate: invoke("pi:kernel-install"),
		checkAppUpdate: invoke("pi:app-update-check"),
		installAppUpdate: invoke("pi:app-update-install"),
		restartForUpdate: invoke("pi:app-update-restart"),

		listSkills: invoke("pi:skills-list"),
		readSkill: invoke("pi:skills-read"),
		deleteSkill: invoke("pi:skills-delete"),

		listMcpServers: invoke("pi:mcp-list"),
		saveMcpServer: invoke("pi:mcp-save"),
		deleteMcpServer: invoke("pi:mcp-delete"),
		setMcpServerEnabled: invoke("pi:mcp-set-enabled"),

		listModelProviders: invoke("pi:model-providers-list"),
		listBuiltinProviders: invoke("pi:model-builtin-providers"),
		saveModelProvider: invoke("pi:model-provider-save"),
		deleteModelProvider: invoke("pi:model-provider-delete"),
		setDefaultModel: invoke("pi:model-provider-default"),
		fetchProviderModels: invoke("pi:model-provider-catalog"),

		prompt: invoke("pi:prompt"),
		steer: invoke("pi:steer"),
		followUp: invoke("pi:follow-up"),
		clearQueue: invoke("pi:clear-queue"),
		abort: invoke("pi:abort"),

		getState: invoke("pi:get-state"),
		getMessages: invoke("pi:get-messages"),
		getMessagesPage: invoke("pi:get-messages-page"),
		getAvailableModels: invoke("pi:get-models"),
		getModelFavorites: invoke("pi:get-model-favorites"),
		setModelFavorite: invoke("pi:set-model-favorite"),
		setModel: invoke("pi:set-model"),
		cycleModel: invoke("pi:cycle-model"),
		getAvailableThinkingLevels: invoke("pi:get-thinking-levels"),
		setThinkingLevel: invoke("pi:set-thinking-level"),
		cycleThinkingLevel: invoke("pi:cycle-thinking-level"),
		listHarnesses: invoke("pi:list-harnesses"),
		setConfigOption: invoke("pi:set-config-option"),

		newSession: invoke("pi:new-session"),
		switchSession: invoke("pi:switch-session"),
		openBackground: invoke("pi:open-background"),
		retainSessions: invoke("pi:retain-sessions"),
		listSessions: invoke("pi:list-sessions"),
		listArchivedSessions: invoke("pi:list-archived-sessions"),
		readSessionMessages: invoke("pi:session-messages"),
		archiveSessions: invoke("pi:archive-sessions"),
		restoreSessions: invoke("pi:restore-sessions"),
		getLiveSession: invoke("pi:live-session"),
		getLiveSessions: invoke("pi:live-sessions"),
		deleteSessions: invoke("pi:delete-sessions"),
		getSessionStats: invoke("pi:get-stats"),
		renameSession: invoke("pi:rename-session"),
		compact: invoke("pi:compact"),
		getForkMessages: invoke("pi:get-fork-messages"),
		fork: invoke("pi:fork"),
		revert: invoke("pi:revert"),
		async sessionTree(path) {
			// Rust supplies bounded previews and links, never the original JSONL.
			const { sessionPath, entries, leafId } = await transport.request("pi:session-tree", [path]);
			return { sessionPath, ...buildSessionTree(entries, leafId) };
		},
		sessionUsage: invoke("pi:session-usage"),

		respondExtensionUi: send("pi:extension-ui-response"),

		listFiles: invoke("pi:files-list"),
		searchFiles: invoke("pi:files-search"),
		previewFile: invoke("pi:files-preview"),
		openHtmlPreview: invoke("pi:html-preview"),
		saveFile: invoke("pi:files-save"),
		gitStatus: invoke("pi:git-status"),
		gitDiff: invoke("pi:git-diff"),
		gitLog: invoke("pi:git-log"),
		gitShow: invoke("pi:git-show"),
		gitCommitFiles: invoke("pi:git-commit-files"),
		gitBranches: invoke("pi:git-branches"),
		gitCheckout: invoke("pi:git-checkout"),
		gitCommit: invoke("pi:git-commit"),
		gitPush: invoke("pi:git-push"),
		gitStage: invoke("pi:git-stage"),
		gitUnstage: invoke("pi:git-unstage"),
		gitDiscard: invoke("pi:git-discard"),

		copyText: invoke("app:copy-text"),
		setWindowResizable,
	};
}

/** Installs the native Tauri bridge onto `window.pi` before the first render. */
export function installTauriBridge(): void {
	const core = tauriCore();
	if (!core) return;
	const globals = window as Window & { pi?: PiBridge };
	globals.pi = createTauriBridge(new TauriTransport(core), (resizable) => {
		return tauriWindow()?.setResizable(resizable) ?? Promise.resolve();
	});
}
