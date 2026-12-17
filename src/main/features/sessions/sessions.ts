/**
 * Session mutations: header repair, renaming, revert cuts, archiving, restoring,
 * and trashing/deleting session files. Read-only listing and streaming parsers
 * live in `./read` and are re-exported here.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { errorMessage } from "@shared/domain/errors";
import { revertSessionContent, type SessionLine } from "@shared/domain/revert";
import type { DeleteSessionsResult, MoveSessionsResult } from "@shared/protocol/types";

import { ARCHIVE_DIR, assertSessionFilePath, invalidateSummaryCache, sessionIdFromPath } from "./read";

export {
	encodeSessionDirName,
	isListableSession,
	listArchivedPiSessions,
	listPiSessions,
	parseSessionMessages,
	parseSessionUsageEntries,
	readPiSessionEntries,
	readPiSessionMessages,
	readPiSessionUsageEntries,
	sessionIdFromPath,
	summarizeSessionContent,
} from "./read";

const execFileAsync = promisify(execFile);

/** Bytes read from the end of a file when only the last entry is needed. */
const TAIL_BYTES = 64 * 1024;

/** The directory that holds the archived sessions of the workspace owning `sessionPath`. */
function archiveDirFor(sessionPath: string): string {
	return join(dirname(sessionPath), ARCHIVE_DIR);
}

/** True when `sessionPath` already sits in an archive folder. */
function isArchivedPath(sessionPath: string): boolean {
	return basename(dirname(sessionPath)) === ARCHIVE_DIR;
}

function assertDeletableSessionPath(sessionPath: string): void {
	assertSessionFilePath(sessionPath, "delete");
}

interface DeleteOutcome {
	path: string;
	ok: boolean;
	method: "trash" | "unlink";
	error?: string;
}

/**
 * Deletes one session file the same way pi's own session picker does:
 * try the `trash` CLI first (recoverable), then fall back to a permanent unlink.
 */
async function deleteSessionFile(sessionPath: string): Promise<DeleteOutcome> {
	assertDeletableSessionPath(sessionPath);
	if (!existsSync(sessionPath)) {
		// Already gone: treat as deleted so a retry is not an error.
		return { path: sessionPath, ok: true, method: "unlink" };
	}

	// Move to OS trash asynchronously so a delete batch does not block the host.
	// On Windows use the native Shell Recycle Bin via VisualBasic.FileIO; on
	// Unix use the `trash` CLI. Fall back to permanent unlink if unavailable.
	let trashError: string | undefined;
	try {
		if (process.platform === "win32") {
			await execFileAsync(
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-WindowStyle",
					"Hidden",
					"-Command",
					"Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:PIDESK_TRASH_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')",
				],
				{
					timeout: 15_000,
					windowsHide: true,
					env: { ...process.env, PIDESK_TRASH_PATH: sessionPath },
				},
			);
		} else {
			const trashArgs = sessionPath.startsWith("-") ? ["--", sessionPath] : [sessionPath];
			try {
				await execFileAsync("trash", trashArgs, { timeout: 15_000 });
			} catch (cliError) {
				if (process.platform === "darwin") {
					await execFileAsync(
						"/usr/bin/osascript",
						[
							"-e",
							"on run argv",
							"-e",
							'tell application "Finder" to delete POSIX file (item 1 of argv)',
							"-e",
							"end run",
							"--",
							sessionPath,
						],
						{ timeout: 15_000 },
					);
				} else {
					throw cliError;
				}
			}
		}
	} catch (error) {
		trashError = errorMessage(error);
	}
	if (!existsSync(sessionPath)) {
		return { path: sessionPath, ok: true, method: "trash" };
	}

	try {
		unlinkSync(sessionPath);
		return { path: sessionPath, ok: true, method: "unlink" };
	} catch (error) {
		const unlinkError = errorMessage(error);
		const hint = trashError ? ` (trash: ${trashError.trim().split("\n")[0]?.slice(0, 200)})` : "";
		return { path: sessionPath, ok: false, method: "unlink", error: `${unlinkError}${hint}` };
	}
}

/**
 * What a session log needs before a header can be put in front of it.
 *
 * Both hosts run this check, and the log body is what the repair rewrites, so
 * the answer carries the surviving lines: `reason` is undefined when the file
 * was only missing its header and names why when it cannot be repaired.
 */
export function checkSessionLog(content: string): { lines?: string[]; reason?: string } {
	const lines = content.split("\n").filter((line) => line.trim());
	if (lines.length === 0) return { reason: "Session file is empty" };

	let first: Record<string, unknown>;
	try {
		first = JSON.parse(lines[0]!) as Record<string, unknown>;
	} catch {
		return { reason: "Session file is not valid JSONL" };
	}
	// Already has a header (possibly not on the first line): nothing to do.
	const hasHeader = lines.some((line) => {
		try {
			return (JSON.parse(line) as { type?: string }).type === "session";
		} catch {
			return false;
		}
	});
	if (hasHeader) return { reason: "Session already has a header" };
	return { lines, reason: first.type ? undefined : "Recovered a session without a header" };
}

/**
 * Repairs a session file that lost its leading `session` header.
 *
 * pi refuses to load such a file ("Session file is not a valid pi session") even
 * though its loader has an explicit branch for headerless entry lists. Appending a
 * header would place it after the entries, so the file is rewritten once with the
 * header first; the message entries are preserved byte-for-byte.
 *
 * Only called after pi itself rejected the file, and only when the first entry is
 * not a header, so a genuinely unreadable file is left untouched.
 *
 * `cwdHint` is the workspace the session was opened from. Without it the cwd is
 * recovered from the directory name, and that encoding is lossy: every `-` in a
 * real folder name reads as a separator, so a repaired header could name a
 * workspace whose session listing would then filter the file out again.
 */
export function repairSessionHeader(sessionPath: string, cwdHint?: string): { repaired: boolean; reason?: string } {
	assertSessionFilePath(sessionPath, "repair");
	if (!existsSync(sessionPath)) return { repaired: false, reason: "Session file is missing" };

	const checked = checkSessionLog(readFileSync(sessionPath, "utf8"));
	if (!checked.lines) return { repaired: false, reason: checked.reason };

	const stats = statSync(sessionPath);
	const header = {
		type: "session",
		version: 3,
		// Derive a stable id from the filename so repeated repairs agree.
		id: sessionIdFromPath(sessionPath) || randomUUID(),
		timestamp: stats.birthtime.toISOString(),
		cwd: cwdHint ?? sessionCwdFromPath(sessionPath),
	};

	const temporary = `${sessionPath}.repair`;
	writeFileSync(temporary, `${JSON.stringify(header)}\n${checked.lines.join("\n")}\n`, "utf8");
	renameSync(temporary, sessionPath);
	return { repaired: true, reason: checked.reason };
}

/**
 * Recovers the workspace path encoded in a session directory name.
 *
 * `--home-dev-projects--` came from `/home/dev/projects`; dashes in real
 * directory names are indistinguishable, so this is a best-effort recovery.
 * Both the local and the remote session reader decode the same directory shape,
 * and the fallback differs only in what "home" means on that host.
 */
export function sessionCwdFromDirName(dirName: string, fallback: string): string {
	const inner = dirName.replace(/^--/, "").replace(/--$/, "");
	return inner ? `/${inner.replace(/-/g, "/")}` : fallback;
}

function sessionCwdFromPath(sessionPath: string): string {
	return sessionCwdFromDirName(basename(dirname(sessionPath)), homedir());
}

/**
 * Renames any session, including one that is not currently open.
 *
 * pi's RPC `set_session_name` only reaches the live session, so renaming another
 * session appends a `session_info` entry of the same shape pi writes itself. The
 * last one wins when listing, and every turn pi appends afterwards keeps pointing
 * at its own parent, so the file stays a valid session.
 */
export function renamePiSession(sessionPath: string, name: string): void {
	assertSessionFilePath(sessionPath, "rename");
	if (!existsSync(sessionPath)) {
		throw new Error(`Session not found: ${sessionPath}`);
	}

	const trimmed = name.trim();
	// Match pi's own entry format; ids are opaque but unique within the file.
	const entry = {
		type: "session_info",
		id: randomUUID().replace(/-/g, "").slice(0, 8),
		parentId: lastEntryId(sessionPath),
		timestamp: new Date().toISOString(),
		...(trimmed ? { name: trimmed } : {}),
	};

	const needsNewline = !fileEndsWithNewline(sessionPath);
	appendFileSync(sessionPath, `${needsNewline ? "\n" : ""}${JSON.stringify(entry)}\n`, "utf8");
}

/** The outcome of cutting a session file, with the ways back it leaves open. */
export interface SessionCut {
	/** False when the message was not in the file, which is then untouched. */
	removed: boolean;
	/** Puts the file back as it was, for a reload pi refused after the cut. */
	restore(): Promise<void>;
	/** Drops the backup once pi has taken the cut file as its session. */
	commit(): Promise<void>;
}

/**
 * Cuts a user message and its reply out of a session file.
 *
 * This is the one place the app rewrites a session instead of appending to it:
 * pi's RPC cannot move a session's leaf, so taking a prompt back means cutting the
 * file at the message before it. Surviving lines are copied byte for byte — only
 * their place in the file matters — and the original is kept aside until pi has
 * reloaded the cut file, so a refused reload can be undone instead of leaving the
 * process and its own file describing two different conversations.
 */
export function rewriteSessionAfterRevert(sessionPath: string, removedEntryId: string): SessionCut {
	assertSessionFilePath(sessionPath, "revert");
	if (!existsSync(sessionPath)) throw new Error(`Session not found: ${sessionPath}`);

	const entries: SessionLine[] = [];
	const text = new Map<SessionLine, string>();
	for (const line of readFileSync(sessionPath, "utf8").split("\n")) {
		if (!line.trim()) continue;
		let entry: SessionLine;
		try {
			entry = JSON.parse(line) as SessionLine;
		} catch {
			// A malformed line is not an entry; pi skips it when loading too.
			continue;
		}
		entries.push(entry);
		text.set(entry, line);
	}

	const { lines: kept, removed } = revertSessionContent({ lines: entries, removedEntryId });
	if (!removed) return { removed, restore: async () => undefined, commit: async () => undefined };

	const backup = `${sessionPath}.revert-bak`;
	renameSync(sessionPath, backup);
	try {
		const body = kept.map((entry) => text.get(entry) ?? JSON.stringify(entry));
		writeFileSync(sessionPath, `${body.join("\n")}\n`, "utf8");
	} catch (error) {
		renameSync(backup, sessionPath);
		throw error;
	}
	// The listing caches a summary by size and mtime; a rewrite must not linger.
	invalidateSummaryCache(sessionPath);
	return {
		removed,
		async restore() {
			// On POSIX, rename atomically replaces the target; unlinking first leaves a crash window.
			renameSync(backup, sessionPath);
			invalidateSummaryCache(sessionPath);
		},
		async commit() {
			unlinkSync(backup);
		},
	};
}

function fileEndsWithNewline(path: string): boolean {
	const { size } = statSync(path);
	if (size === 0) return true;
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.alloc(1);
		readSync(fd, buffer, 0, 1, size - 1);
		return buffer[0] === 0x0a;
	} finally {
		closeSync(fd);
	}
}

/** Reads the last JSONL entry id, used as the parent for an appended entry. */
function lastEntryId(path: string): string | null {
	// Only the tail matters in the common case, but a single trailing line with a
	// base64 screenshot or large tool output can exceed 64 KB. Expand the tail
	// window until a complete entry is found instead of returning `null`.
	const { size } = statSync(path);
	if (size === 0) return null;

	const fd = openSync(path, "r");
	try {
		let windowBytes = TAIL_BYTES;
		for (;;) {
			const start = Math.max(0, size - windowBytes);
			const length = size - start;
			const buffer = Buffer.allocUnsafe(length);
			readSync(fd, buffer, 0, length, start);
			const content = buffer.toString("utf8");
			const lines = content.split("\n");
			// Drop a partial leading line when we started mid-file.
			const first = start > 0 ? 1 : 0;
			for (let index = lines.length - 1; index >= first; index -= 1) {
				const line = lines[index]!.trim();
				if (!line) continue;
				try {
					const entry = JSON.parse(line) as { id?: unknown };
					if (typeof entry.id === "string" && entry.id) return entry.id;
				} catch {
					// Ignore a partially written trailing line.
				}
			}
			if (start === 0) return null;
			windowBytes = Math.min(size, windowBytes * 4);
		}
	} finally {
		closeSync(fd);
	}
}

/**
 * Moves one session file to `target`, never overwriting an existing file.
 *
 * Archiving is a rename inside the same workspace folder, so it is atomic and
 * keeps the file's mtime: a restored session returns to its old place in the
 * list instead of looking freshly used.
 */
function moveSessionFile(sessionPath: string, target: string): void {
	if (existsSync(target)) {
		throw new Error(`A session already exists at ${target}`);
	}
	mkdirSync(dirname(target), { recursive: true });
	renameSync(sessionPath, target);
	invalidateSummaryCache(sessionPath);
}

/** Absolute session paths in input order, with repeats collapsed. */
function uniqueSessionPaths(sessionPaths: string[]): string[] {
	const seen = new Set<string>();
	return sessionPaths
		.map((sessionPath) => resolve(sessionPath))
		.filter((sessionPath) => {
			if (seen.has(sessionPath)) return false;
			seen.add(sessionPath);
			return true;
		});
}

/**
 * Runs `move` over a batch of session paths, skipping duplicates, and reports
 * the outcome per path so one bad file cannot block the rest.
 */
function moveSessionBatch(sessionPaths: string[], move: (sessionPath: string) => void): MoveSessionsResult {
	const moved: string[] = [];
	const failed: MoveSessionsResult["failed"] = [];

	for (const sessionPath of uniqueSessionPaths(sessionPaths)) {
		try {
			move(sessionPath);
			moved.push(sessionPath);
		} catch (error) {
			failed.push({ path: sessionPath, error: errorMessage(error) });
		}
	}

	return { moved, failed };
}

/**
 * Archives sessions by moving their files into the workspace's `.archive`
 * folder. Failures are reported per path so one bad file cannot block a batch.
 *
 * The caller closes the pi processes that own these files first: pi keeps
 * appending to the file it opened, so a moved file would keep growing under the
 * path the sidebar no longer lists. Archiving therefore ends a run the same way
 * deleting does.
 */
export function archivePiSessions(sessionPaths: string[]): MoveSessionsResult {
	return moveSessionBatch(sessionPaths, (sessionPath) => {
		assertSessionFilePath(sessionPath, "archive");
		if (isArchivedPath(sessionPath)) throw new Error("This session is already archived");
		// A session that was never written to disk (an untouched new one) has no
		// file to move; it still leaves the list, like an already-missing delete.
		if (!existsSync(sessionPath)) return;
		moveSessionFile(sessionPath, join(archiveDirFor(sessionPath), basename(sessionPath)));
	});
}

/** Moves archived sessions back into the workspace listing. */
export function restorePiSessions(sessionPaths: string[]): MoveSessionsResult {
	return moveSessionBatch(sessionPaths, (sessionPath) => {
		assertSessionFilePath(sessionPath, "restore");
		if (!isArchivedPath(sessionPath)) throw new Error("This session is not archived");
		if (!existsSync(sessionPath)) throw new Error(`Session not found: ${sessionPath}`);
		moveSessionFile(sessionPath, join(dirname(dirname(sessionPath)), basename(sessionPath)));
	});
}

/**
 * Deletes several sessions. Failures are reported per path instead of aborting
 * the batch, so one unreadable file cannot block the rest.
 *
 * @param activeSessionPath the session pi is currently writing; refused because
 *   deleting it would leave the running agent appending to a removed file.
 */
export async function deletePiSessions(
	sessionPaths: string[],
	activeSessionPath?: string,
): Promise<DeleteSessionsResult> {
	const active = activeSessionPath ? resolve(activeSessionPath) : undefined;
	const deleted: string[] = [];
	const results: DeleteOutcome[] = [];

	for (const sessionPath of uniqueSessionPaths(sessionPaths)) {
		if (active && sessionPath === active) {
			results.push({
				path: sessionPath,
				ok: false,
				method: "unlink",
				error: "This session is currently open. Switch to another session before deleting it.",
			});
			continue;
		}

		try {
			const outcome = await deleteSessionFile(sessionPath);
			results.push(outcome);
			if (outcome.ok) {
				deleted.push(sessionPath);
				invalidateSummaryCache(sessionPath);
			}
		} catch (error) {
			results.push({
				path: sessionPath,
				ok: false,
				method: "unlink",
				error: errorMessage(error),
			});
		}
	}

	const failures = results.filter((result) => !result.ok);
	const movedToTrash = results.filter((result) => result.ok && result.method === "trash").length;
	return {
		deleted,
		failed: failures.map((failure) => ({ path: failure.path, error: failure.error ?? "unknown error" })),
		movedToTrash,
		permanentlyDeleted: deleted.length - movedToTrash,
	};
}
