import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The on-disk error log, the only record that outlives a crash or a restart:
 * toasts and transcript errors die with the window, and pi's stderr tail lives
 * in memory only. The file is `userData/logs/main.log`, so a user reporting a
 * bug can be pointed at one known place (`~/.config/pidesk/logs` on Linux).
 *
 * Nothing here may throw: a logger that becomes the crash it was recording has
 * made the situation worse, so every write swallows its own failure.
 */

const LOG_FILE = "main.log";
/** One rotated generation is kept; enough to compare runs, small on disk. */
const BACKUP_SUFFIX = ".prev";
const MAX_LOG_BYTES = 2 * 1024 * 1024;

/** Set by `initErrorLog`; unset until then, and every call is a no-op without it. */
let logFile: string | undefined;

/** Points the log at `dir/main.log`, creating the directory when needed. */
export function initErrorLog(dir: string): void {
	logFile = join(dir, LOG_FILE);
	try {
		mkdirSync(dir, { recursive: true });
	} catch {
		// The writes below stay enabled: they will fail and be swallowed, which
		// keeps a read-only profile from changing app behaviour.
	}
}

/** One line of context, not an exception: version banners and similar markers. */
export function logInfo(scope: string, message: string): void {
	write(`${new Date().toISOString()} [info] ${scope}: ${message}\n`);
}

/**
 * Records one exception (or plain failure message) with its stack and any extra
 * context, e.g. a crashed pi's stderr tail.
 */
export function logError(scope: string, error: unknown, detail?: string): void {
	write(formatLogEntry(new Date(), scope, error, detail));
}

/** Pure formatting, so the shape is testable without touching the filesystem. */
export function formatLogEntry(now: Date, scope: string, error: unknown, detail?: string): string {
	const message = typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
	const lines = [`${now.toISOString()} [error] ${scope}: ${message}`];
	// The stack repeats the message in its first line; only the frames add anything.
	if (error instanceof Error && error.stack) {
		const frames = error.stack.split("\n").slice(1).join("\n").trimEnd();
		if (frames) lines.push(indent(frames));
	}
	if (detail) lines.push(indent(detail));
	return `${lines.join("\n")}\n`;
}

function indent(block: string): string {
	return block
		.split("\n")
		.map((line) => `  ${line}`)
		.join("\n");
}

function write(entry: string): void {
	if (!logFile) return;
	try {
		rotateIfNeeded();
		appendFileSync(logFile, entry, "utf8");
	} catch {
		// An unwritable log is itself recorded nowhere; dropping the entry is the
		// only option that cannot make the original failure harder to diagnose.
	}
}

/** Keeps the file bounded by keeping one previous generation, not by truncating. */
function rotateIfNeeded(): void {
	if (!logFile) return;
	try {
		if (statSync(logFile).size < MAX_LOG_BYTES) return;
		renameSync(logFile, logFile + BACKUP_SUFFIX);
	} catch {
		// No file yet, or the rename lost a race with another write: appending
		// still works either way.
	}
}
