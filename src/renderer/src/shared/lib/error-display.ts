/**
 * Centralized error presentation for the renderer.
 *
 * Translates known OpenCode, Codex, Pi, JSON-RPC, OS, and JS failures into
 * friendly localized messages and suppresses raw stack traces, protocol dumps,
 * ANSI sequences, and benign internal cancellation errors.
 */
import { errorMessage, stripAnsi } from "@shared/domain/errors";

import { harnessDisplayName, isHarnessId, type HarnessId } from "@shared/domain/harness";
import { t } from "../../i18n";

export interface PresentedError {
	message: string;
	detail?: string;
}

const PLUMBING_PREFIX =
	/^(?:Error invoking remote method '[^']*':\s*|(?:Uncaught )?(?:Error|TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError):\s*)+/i;

const BENIGN_INTERNAL = /^(?:Session switch superseded|Session changed)$/i;

const RAW_TECHNICAL =
	/\n\s*at\s+|\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|ENOENT|EINVAL|EPIPE|EISDIR|EBUSY|EEXIST|EMFILE|SQLITE_[A-Z0-9_]*|JSON-RPC|thread-store conflict)\b|\bcode\s*-32\d{3}\b|panicked at|Invalid params:|Internal error:|Method not found|Parse error|Unknown desktop|Invalid desktop|Configuration tool exited|OpenCode .* failed|ACP response exceeded|did not return a/i;

const RAW_JSON_DUMP = /^\s*[{[][\s\S]*[}\]]\s*$/;

const ABSOLUTE_PATH = /(?:^|[\s"'(])(?:[A-Za-z]:\\|\/(?:home|Users|tmp|usr|opt|var|etc)\/)/;

function sanitize(raw?: string): string | undefined {
	if (!raw) return undefined;
	const cleaned = stripAnsi(raw).replace(PLUMBING_PREFIX, "").trim();
	return cleaned || undefined;
}

function isBenignInternalError(text?: string): boolean {
	return Boolean(text && BENIGN_INTERNAL.test(text));
}

function missingCli(text: string, harness?: HarnessId): PresentedError {
	// Prefer the session owner. A directory named "pi" is not an executable name.
	const words = text
		.toLowerCase()
		.split(/\s+/)
		.map((word) => word.split(/[\\/]/).at(-1) ?? "");
	const id =
		harness ??
		words
			.join(" ")
			.split(/[^a-z0-9]+/)
			.find(isHarnessId);
	return {
		message: id ? t("error.cliMissing", { name: harnessDisplayName(id) }) : t("error.unknownKernel"),
		detail: t("error.cliMissingHint"),
	};
}

/** Only an explicit sign-in requirement should interrupt a session open. */
export function requiresLogin(message?: string): boolean {
	return /^(?:(?:ACP|JSON-RPC) (?:error|request failed)(?: -32000)?:\s*)?(?:authentication|login|sign[- ]in) (?:is )?required[.!]?$/i.test(
		sanitize(message) ?? "",
	);
}

function classifyKnownError(text: string, harness?: HarnessId): PresentedError | null {
	if (requiresLogin(text)) return { message: t("setup.loginRequired"), detail: t("setup.loginHint") };
	if (/kernel update in progress/i.test(text)) return { message: t("kernel.busy") };
	if (text === "Codex thread retained by PiDesk") {
		return { message: t("error.codexThreadRetained"), detail: t("error.codexThreadRetainedHint") };
	}
	if (/already has an active writer/i.test(text)) {
		return { message: t("error.codexThreadLocked"), detail: t("error.codexThreadLockedHint") };
	}
	if (/session not found|no rollout found|session file is missing|unknown session/i.test(text)) {
		return { message: t("error.sessionMissing"), detail: t("error.sessionMissingHint") };
	}
	if (
		/CLI is not installed|desktop GUI binary was found|could not start acp harness|executable missing|command not found|not found in path/i.test(
			text,
		)
	) {
		return missingCli(text, harness);
	}
	if (
		/process is not running|app-server is not running|process exited|is not running|is stopping|no process owns/i.test(
			text,
		)
	) {
		return { message: t("error.agentStopped"), detail: t("error.agentStoppedHint") };
	}
	if (/wait for the current response|turn is still running|session is busy/i.test(text)) {
		return { message: t("error.sessionBusy"), detail: t("error.sessionBusyHint") };
	}
	if (/session is loading/i.test(text)) {
		return { message: t("error.sessionLoading"), detail: t("error.sessionLoadingHint") };
	}
	if (/timed out|timeout|etimedout/i.test(text)) {
		return { message: t("error.timedOut"), detail: t("error.timedOutHint") };
	}
	if (
		/\b(?:econnrefused|econnreset|enotfound|ehostunreach|networkerror)\b|fetch failed|connection refused/i.test(text)
	) {
		return { message: t("error.network"), detail: t("error.networkHint") };
	}
	if (
		/does not support|is not supported|unavailable|unsupported (?:acp )?harness|unsupported config option|cannot use acp/i.test(
			text,
		)
	) {
		return { message: t("error.unsupported"), detail: t("error.unsupportedHint") };
	}
	if (/is not valid json|must contain a json object|must be an object|unexpected token|invalid toml/i.test(text)) {
		return { message: t("error.invalidConfig"), detail: t("error.invalidConfigHint") };
	}
	if (
		/\b(?:eacces|eperm)\b|permission denied|outside (?:the |open )?workspace|belongs to another workspace|only approved workspace paths/i.test(
			text,
		)
	) {
		return { message: t("error.accessDenied"), detail: t("error.accessDeniedHint") };
	}
	if (/\benoent\b|no such file or directory/i.test(text)) {
		return { message: t("error.fileMissing"), detail: t("error.fileMissingHint") };
	}
	if (/\b429\b|rate.?limit|too many requests|quota exceeded/i.test(text)) {
		return { message: t("error.rateLimited"), detail: t("error.rateLimitedHint") };
	}
	if (/\b401\b|\b403\b|unauthorized|invalid api key|authentication failed|auth failed/i.test(text)) {
		return { message: t("error.authFailed"), detail: t("error.authFailedHint") };
	}
	return null;
}

function isRawTechnicalError(text: string): boolean {
	return (
		RAW_TECHNICAL.test(text) ||
		RAW_JSON_DUMP.test(text) ||
		ABSOLUTE_PATH.test(text) ||
		(text.length > 180 && /[\n:]/.test(text))
	);
}

export function isNodeVersionError(text?: string): boolean {
	return (
		!!text && /Node\.js is too old for Pi|['"]node:fs['"] does not provide an export named ['"]globSync['"]/.test(text)
	);
}

/**
 * Formats an error for display in notices, banners, and status bars.
 * Returns `null` when a benign internal cancellation should stay silent.
 */
export function presentError(message?: string, detail?: string, harness?: HarnessId): PresentedError | null {
	const cleanMsg = sanitize(message);
	const cleanDetail = sanitize(detail);
	if (isBenignInternalError(cleanMsg) || isBenignInternalError(cleanDetail)) return null;
	if (!cleanMsg && !cleanDetail) {
		return { message: t("error.unexpected"), detail: t("error.unexpectedHint") };
	}
	const isUpstreamStderr = cleanMsg === t("store.upstreamError");
	if (!isUpstreamStderr && (isNodeVersionError(cleanMsg) || isNodeVersionError(cleanDetail))) {
		return { message: t("kernel.add.node") };
	}
	if (cleanMsg) {
		const known = classifyKnownError(cleanMsg, harness);
		if (known) return known;
	}
	if (cleanDetail && !isUpstreamStderr) {
		const known = classifyKnownError(cleanDetail, harness);
		if (known) {
			if (cleanMsg && !isRawTechnicalError(cleanMsg)) {
				return {
					message: cleanMsg,
					detail: known.detail ? `${known.message} — ${known.detail}` : known.message,
				};
			}
			return known;
		}
	}
	if (cleanMsg && isRawTechnicalError(cleanMsg)) {
		return { message: t("error.unexpected"), detail: t("error.unexpectedHint") };
	}
	if (cleanDetail && !isUpstreamStderr && isRawTechnicalError(cleanDetail)) {
		return { message: cleanMsg ?? t("error.unexpected"), detail: t("error.unexpectedHint") };
	}
	return { message: cleanMsg ?? t("error.unexpected"), ...(cleanDetail ? { detail: cleanDetail } : {}) };
}

/** Formats a caught error as a single readable string for inline dialog banners. */
export function presentErrorText(error: unknown, harness?: HarnessId): string {
	const presented = presentError(errorMessage(error), undefined, harness);
	if (!presented) return "";
	return presented.detail ? `${presented.message} — ${presented.detail}` : presented.message;
}
