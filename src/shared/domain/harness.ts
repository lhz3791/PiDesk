/**
 * Universal multi-harness domain types and session reference helpers.
 *
 * The WebView only ever references curated built-in harness IDs — never raw
 * executables, arguments, or arbitrary protocol paths.
 */

export type HarnessId = "pi" | "opencode" | "gemini" | "claude" | "codex";

export const HARNESS_IDS: readonly HarnessId[] = ["pi", "opencode", "gemini", "claude", "codex"];

export function isHarnessId(value: unknown): value is HarnessId {
	return typeof value === "string" && (HARNESS_IDS as readonly string[]).includes(value);
}

export type HarnessProtocol = "pi-rpc" | "acp" | "codex-app-server";

export type RevertMode = "chat-only" | "workspace-snapshot" | false;

export interface HarnessCapabilities {
	listSessions: boolean;
	loadSession: boolean;
	resumeOnRestart: boolean;
	dormantPreview: boolean;
	steeringQueue: boolean;
	/** The harness accepts input in the active turn without a Pi message queue. */
	directSteering?: boolean;
	fork: boolean;
	revert: RevertMode;
	compact: boolean;
	sessionTree: boolean;
	archive: boolean;
	renameSession: boolean;
	deleteSession: boolean;
	usageStats: boolean;
	providerSettings: boolean;
	mcpSettings: boolean;
	projectTrust: boolean;
	quickCommit: boolean;
	configOptions: boolean;
}

export function supportsSteering(capabilities: HarnessCapabilities): boolean {
	return capabilities.steeringQueue || capabilities.directSteering === true;
}

export interface HarnessConfigChoice {
	value: string;
	name: string;
	description?: string;
}

export interface HarnessConfigOption {
	id: string;
	category?: "model" | "mode" | "thought_level" | "other";
	name: string;
	currentValue: string;
	options: HarnessConfigChoice[];
}

export interface HarnessInfo {
	id: HarnessId;
	name: string;
	shortLabel: string;
	protocol: HarnessProtocol;
	available: boolean;
	version?: string;
	missingReason?: string;
	capabilities: HarnessCapabilities;
}

export const DEFAULT_PI_CAPABILITIES: HarnessCapabilities = {
	listSessions: true,
	loadSession: true,
	resumeOnRestart: true,
	dormantPreview: true,
	steeringQueue: true,
	fork: true,
	revert: "chat-only",
	compact: true,
	sessionTree: true,
	archive: true,
	renameSession: true,
	deleteSession: true,
	usageStats: true,
	providerSettings: true,
	mcpSettings: true,
	projectTrust: true,
	quickCommit: true,
	configOptions: true,
};

export const DEFAULT_ACP_CAPABILITIES: HarnessCapabilities = {
	listSessions: true,
	loadSession: true,
	resumeOnRestart: false,
	dormantPreview: false,
	steeringQueue: false,
	fork: false,
	revert: false,
	compact: false,
	sessionTree: true,
	archive: false,
	renameSession: false,
	deleteSession: true,
	usageStats: true,
	providerSettings: true,
	mcpSettings: true,
	projectTrust: false,
	quickCommit: false,
	configOptions: true,
};

export const HARNESS_SHORT_LABELS: Record<HarnessId, string> = {
	pi: "Pi",
	opencode: "OC",
	gemini: "GM",
	claude: "CL",
	codex: "CX",
};

export const HARNESS_DISPLAY_NAMES: Record<HarnessId, string> = {
	pi: "Pi",
	opencode: "OpenCode",
	gemini: "Gemini CLI",
	claude: "Claude Code",
	codex: "Codex CLI",
};

export function harnessDisplayName(id: HarnessId, harnesses?: readonly HarnessInfo[]): string {
	return harnesses?.find((item) => item.id === id)?.name ?? HARNESS_DISPLAY_NAMES[id];
}

export interface ParsedSessionRef {
	harnessId: HarnessId;
	nativeId: string;
}

const ACP_PREFIX = "acp://";

/**
 * Formats a harness + native session id into the unified opaque session key.
 * Pi sessions keep their raw `.jsonl` path so existing settings and pins stay valid.
 */
export function formatSessionRef(harnessId: HarnessId, nativeId: string): string {
	return harnessId === "pi" ? nativeId : `${ACP_PREFIX}${harnessId}/${nativeId}`;
}

/**
 * Parses an opaque session ref into its owning harness and native id.
 * Any ref without the `acp://` prefix is treated as a Pi session path.
 */
export function parseSessionRef(ref: string): ParsedSessionRef {
	if (!ref.startsWith(ACP_PREFIX)) {
		return { harnessId: "pi", nativeId: ref };
	}
	const rest = ref.slice(ACP_PREFIX.length);
	const slash = rest.indexOf("/");
	if (slash <= 0 || slash === rest.length - 1) {
		throw new Error(`Invalid ACP session reference: ${ref}`);
	}
	const candidate = rest.slice(0, slash);
	const nativeId = rest.slice(slash + 1);
	if (!isHarnessId(candidate) || candidate === "pi") {
		throw new Error(`Unsupported ACP harness in session reference: ${ref}`);
	}
	return { harnessId: candidate, nativeId };
}

/** Returns the harness owning a session summary or path ref. */
export function harnessOfSession(summaryOrPath: { harnessId?: HarnessId; path: string }): HarnessId {
	if (summaryOrPath.harnessId) return summaryOrPath.harnessId;
	try {
		return parseSessionRef(summaryOrPath.path).harnessId;
	} catch {
		return "pi";
	}
}
