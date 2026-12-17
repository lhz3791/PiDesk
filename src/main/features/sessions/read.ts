/**
 * Read-only session storage queries, streaming JSONL scanners, and path guards.
 */
import { existsSync, lstatSync, type Stats } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { textOfContent } from "@shared/domain/content";
import { parseSessionTreeEntry, type SessionTreeEntry } from "@shared/domain/session-tree";
import type { CustomMessage, SessionSummary, TranscriptMessage } from "@shared/protocol/types";

import { piAgentDir } from "../../platform/pi-dir";

export const ARCHIVE_DIR = ".archive";
const READ_CHUNK_BYTES = 64 * 1024;
const MAX_CONCURRENT_SESSION_READS = 8;

/** Mirrors pi's `getDefaultSessionDir` encoding. */
export function encodeSessionDirName(cwd: string): string {
	const safe = cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-");
	return `--${safe}--`;
}

/** The session id pi encodes in a file name: everything after the last `_`, sans suffix. */
export function sessionIdFromPath(sessionPath: string): string {
	return basename(sessionPath)
		.replace(/^.*_/, "")
		.replace(/\.jsonl$/, "");
}

function forkedFromId(parentSession: unknown): string | undefined {
	if (typeof parentSession !== "string") return undefined;
	if (!/_[^/\\]+\.jsonl$/.test(parentSession)) return undefined;
	const id = sessionIdFromPath(parentSession);
	return /^[\w-]+$/.test(id) ? id : undefined;
}

function sessionsRoot(): string {
	return join(piAgentDir(), "sessions");
}

/**
 * Guard against reading or mutating anything outside pi's session storage.
 * Only `.jsonl` files directly inside a workspace folder or its `.archive` qualify.
 */
export function assertSessionFilePath(sessionPath: string, action: string): void {
	if (!isAbsolute(sessionPath)) {
		throw new Error(`Refusing to ${action} a non-absolute path: ${sessionPath}`);
	}
	const root = resolve(sessionsRoot());
	const target = resolve(sessionPath);
	const rel = relative(root, target);
	const segments = rel.split(sep);
	const inside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
	const listed = segments.length === 2 && segments[1]!.endsWith(".jsonl");
	const archived = segments.length === 3 && segments[1] === ARCHIVE_DIR && segments[2]!.endsWith(".jsonl");
	if (!inside || !(listed || archived)) {
		throw new Error(`Refusing to ${action} a file outside pi's session storage: ${sessionPath}`);
	}
	for (const candidate of [target, dirname(target), archived ? dirname(dirname(target)) : root]) {
		if (candidate === root) continue;
		try {
			if (lstatSync(candidate).isSymbolicLink()) {
				throw new Error(`Refusing to ${action} a symlinked session path: ${sessionPath}`);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}

async function forEachLine(path: string, onLine: (line: string) => void): Promise<void> {
	const handle = await open(path, "r");
	try {
		const decoder = new TextDecoder("utf-8");
		const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
		let pending = "";
		for (;;) {
			const { bytesRead } = await handle.read(buffer, 0, READ_CHUNK_BYTES, null);
			if (bytesRead === 0) break;
			pending += decoder.decode(buffer.subarray(0, bytesRead), { stream: true });
			let start = 0;
			let index = pending.indexOf("\n");
			while (index >= 0) {
				onLine(pending.slice(start, index));
				start = index + 1;
				index = pending.indexOf("\n", start);
			}
			pending = start > 0 ? pending.slice(start) : pending;
		}
		pending += decoder.decode();
		if (pending.trim()) onLine(pending);
	} finally {
		await handle.close();
	}
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		for (;;) {
			const index = next++;
			if (index >= items.length) return;
			results[index] = await fn(items[index]!);
		}
	});
	await Promise.all(workers);
	return results;
}

interface SummaryCacheEntry {
	size: number;
	mtimeMs: number;
	summary: SessionSummary;
}

interface SessionFileInfo {
	size: number;
	mtimeMs: number;
	birthtime?: Date;
}

function createSummaryAccumulator() {
	let cwd = "";
	let created: Date | undefined;
	let name: string | undefined;
	let firstMessage = "";
	let messageCount = 0;
	let forkedFrom: string | undefined;
	let unfinished = false;
	let endedCleanly = false;

	return {
		add(line: string): void {
			if (!line.trim()) return;
			let entry: Record<string, unknown>;
			try {
				entry = JSON.parse(line) as Record<string, unknown>;
			} catch {
				return;
			}
			if (entry.type === "session") {
				cwd = String(entry.cwd ?? "");
				const timestamp = String(entry.timestamp ?? "");
				if (timestamp) created = new Date(timestamp);
				forkedFrom = forkedFromId(entry.parentSession);
				return;
			}
			if (entry.type === "session_info" && typeof entry.name === "string") {
				name = entry.name;
				return;
			}
			if (entry.type === "message") {
				const message = entry.message as Record<string, unknown> | undefined;
				if (!message || message.role === "system") return;
				messageCount += 1;
				if (message.role === "user" || message.role === "toolResult") {
					unfinished = true;
					endedCleanly = false;
				} else if (message.role === "assistant") {
					endedCleanly = message.stopReason === "stop";
					unfinished = !endedCleanly && message.stopReason !== "aborted";
				} else {
					unfinished = false;
					endedCleanly = false;
				}
				if (message.role === "user" && !firstMessage) {
					firstMessage = textOfContent(message.content, " ").replace(/\s+/g, " ").trim().slice(0, 200);
				}
			}
		},

		finish(path: string, info: SessionFileInfo): SessionSummary {
			const createdAt = created ?? info.birthtime ?? new Date(info.mtimeMs);
			return {
				path,
				id: sessionIdFromPath(path),
				cwd,
				name,
				created: createdAt.toISOString(),
				modified: new Date(info.mtimeMs).toISOString(),
				messageCount,
				firstMessage,
				...(unfinished ? { unfinished } : {}),
				...(endedCleanly ? { endedCleanly } : {}),
				...(forkedFrom ? { forkedFrom } : {}),
			};
		},
	};
}

export function summarizeSessionContent(path: string, content: string, info: SessionFileInfo): SessionSummary {
	const accumulator = createSummaryAccumulator();
	for (const line of content.split("\n")) accumulator.add(line);
	return accumulator.finish(path, info);
}

const summaryCache = new Map<string, SummaryCacheEntry>();

export function invalidateSummaryCache(sessionPath: string): void {
	summaryCache.delete(sessionPath);
}

async function summarizeSessionFile(path: string, stats: Stats): Promise<SessionSummary | undefined> {
	const cached = summaryCache.get(path);
	if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) return cached.summary;

	const accumulator = createSummaryAccumulator();
	try {
		await forEachLine(path, (line) => accumulator.add(line));
	} catch {
		return undefined;
	}

	const summary = accumulator.finish(path, {
		size: stats.size,
		mtimeMs: stats.mtimeMs,
		birthtime: stats.birthtime,
	});
	summaryCache.set(path, { size: stats.size, mtimeMs: stats.mtimeMs, summary });
	return summary;
}

export function isListableSession(summary: SessionSummary): boolean {
	return summary.messageCount > 0;
}

async function listSessionsIn(dir: string, cwd: string): Promise<SessionSummary[]> {
	let files: string[];
	try {
		files = (await readdir(dir)).filter((file) => file.endsWith(".jsonl"));
	} catch {
		return [];
	}

	const summaries = await mapWithConcurrency(files, MAX_CONCURRENT_SESSION_READS, async (file) => {
		const path = join(dir, file);
		try {
			return await summarizeSessionFile(path, await stat(path));
		} catch {
			return undefined;
		}
	});

	const listed: SessionSummary[] = [];
	for (const summary of summaries) {
		if (!summary || !isListableSession(summary)) continue;
		if (!summary.cwd || summary.cwd === cwd) listed.push(summary);
	}

	const present = new Set(files.map((file) => join(dir, file)));
	for (const key of summaryCache.keys()) {
		if (dirname(key) === dir && !present.has(key)) summaryCache.delete(key);
	}

	return listed.sort((a, b) => b.modified.localeCompare(a.modified));
}

export async function listPiSessions(cwd: string): Promise<SessionSummary[]> {
	return listSessionsIn(join(sessionsRoot(), encodeSessionDirName(cwd)), cwd);
}

export async function listArchivedPiSessions(cwd: string): Promise<SessionSummary[]> {
	return listSessionsIn(join(sessionsRoot(), encodeSessionDirName(cwd), ARCHIVE_DIR), cwd);
}

function appendSessionEntry(messages: TranscriptMessage[], entry: Record<string, unknown>): void {
	const timestamp = Date.parse(String(entry.timestamp ?? "")) || 0;
	switch (entry.type) {
		case "message":
			if (entry.message) messages.push(entry.message as TranscriptMessage);
			return;
		case "custom_message":
			messages.push({
				role: "custom",
				customType: String(entry.customType ?? ""),
				content: entry.content as CustomMessage["content"],
				display: entry.display !== false,
				timestamp,
			});
			return;
		case "compaction":
			if (typeof entry.summary !== "string") return;
			messages.push({
				role: "compactionSummary",
				summary: entry.summary,
				tokensBefore: Number(entry.tokensBefore ?? 0),
				timestamp,
			});
			return;
		case "branch_summary":
			if (typeof entry.summary !== "string") return;
			messages.push({
				role: "branchSummary",
				summary: entry.summary,
				fromId: typeof entry.fromId === "string" ? entry.fromId : null,
				timestamp,
			});
			return;
		default:
			return;
	}
}

export function parseSessionMessages(content: string): TranscriptMessage[] {
	const messages: TranscriptMessage[] = [];
	for (const line of content.split("\n")) {
		if (!line.trim()) continue;
		let entry: Record<string, unknown>;
		try {
			entry = JSON.parse(line) as Record<string, unknown>;
		} catch {
			continue;
		}
		appendSessionEntry(messages, entry);
	}
	return messages;
}

export async function readPiSessionMessages(sessionPath: string): Promise<TranscriptMessage[]> {
	assertSessionFilePath(sessionPath, "read");
	if (!existsSync(sessionPath)) throw new Error(`Session not found: ${sessionPath}`);

	const messages: TranscriptMessage[] = [];
	await forEachLine(sessionPath, (line) => {
		if (!line.trim()) return;
		let entry: Record<string, unknown>;
		try {
			entry = JSON.parse(line) as Record<string, unknown>;
		} catch {
			return;
		}
		appendSessionEntry(messages, entry);
	});
	return messages;
}

export async function readPiSessionEntries(sessionPath: string): Promise<SessionTreeEntry[]> {
	assertSessionFilePath(sessionPath, "read");
	if (!existsSync(sessionPath)) throw new Error(`Session not found: ${sessionPath}`);

	const entries: SessionTreeEntry[] = [];
	await forEachLine(sessionPath, (line) => {
		const entry = parseSessionTreeEntry(line);
		if (entry) entries.push(entry);
	});
	return entries;
}

export async function readPiSessionUsageEntries(sessionPath: string): Promise<unknown[]> {
	assertSessionFilePath(sessionPath, "read");
	if (!existsSync(sessionPath)) throw new Error(`Session not found: ${sessionPath}`);

	const entries: unknown[] = [];
	await forEachLine(sessionPath, (line) => {
		const entry = parseUsageLine(line);
		if (entry) entries.push(entry);
	});
	return entries;
}

export function parseSessionUsageEntries(content: string): unknown[] {
	const entries: unknown[] = [];
	for (const line of content.split("\n")) {
		const entry = parseUsageLine(line);
		if (entry) entries.push(entry);
	}
	return entries;
}

function parseUsageLine(line: string): Record<string, unknown> | undefined {
	if (!line.trim()) return undefined;
	let entry: Record<string, unknown>;
	try {
		entry = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return undefined;
	}
	return hasUsageEntry(entry) ? entry : undefined;
}

function hasUsageEntry(entry: Record<string, unknown>): boolean {
	if (entry.type === "message") {
		const message = entry.message as { usage?: unknown } | undefined;
		return Boolean(message?.usage);
	}
	if (entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary") {
		return Boolean(entry.usage);
	}
	return false;
}
