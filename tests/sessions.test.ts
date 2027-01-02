import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep session deletion tests fast and out of the user's real OS Trash.
let trashFallback = false;
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	return {
		...actual,
		execFile(file: string, args: readonly string[], optionsOrCb: unknown, maybeCb?: unknown) {
			const cb = (typeof optionsOrCb === "function" ? optionsOrCb : maybeCb) as (
				error: Error | null,
				stdout?: string,
				stderr?: string,
			) => void;
			if (file === "trash") {
				const target = args.at(-1);
				if (trashFallback || !target) {
					cb(Object.assign(new Error("trash unavailable"), { code: "ENOENT" }));
					return {} as ReturnType<typeof actual.execFile>;
				}
				const trashDir = join(process.env.PI_AGENT_DIR!, ".test-trash");
				mkdirSync(trashDir, { recursive: true });
				renameSync(target, join(trashDir, `${Date.now()}-${Math.random().toString(36).slice(2)}-${basename(target)}`));
				cb(null, "", "");
				return {} as ReturnType<typeof actual.execFile>;
			}
			return actual.execFile(file, args, optionsOrCb as never, maybeCb as never);
		},
	};
});

import * as sessionsModule from "../src/main/features/sessions/sessions";

// The sessions module reads PI_AGENT_DIR lazily, so the env var can point each
// test at its own sandbox.
let agentDir: string;

function writeSession(dirName: string, fileName: string, lines: string[]): string {
	const dir = join(agentDir, "sessions", dirName);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, fileName);
	writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
	return path;
}

function header(cwd: string, id = "abc", parentSession?: string): string {
	return JSON.stringify({
		type: "session",
		version: 3,
		id,
		timestamp: "2024-12-03T14:00:00.000Z",
		cwd,
		...(parentSession ? { parentSession } : {}),
	});
}

function userMessage(text: string): string {
	return JSON.stringify({
		type: "message",
		id: "m1",
		parentId: null,
		timestamp: "2024-12-03T14:00:01.000Z",
		message: { role: "user", content: [{ type: "text", text }], timestamp: 1_733_234_401_000 },
	});
}

beforeEach(() => {
	trashFallback = false;
	agentDir = mkdtempSync(join(tmpdir(), "pidesk-sessions-"));
	process.env.PI_AGENT_DIR = agentDir;
});

afterEach(() => {
	rmSync(agentDir, { recursive: true, force: true });
	delete process.env.PI_AGENT_DIR;
});

describe("session listing", () => {
	it("encodes the workspace directory the same way pi does", () => {
		expect(sessionsModule.encodeSessionDirName("/home/dev/projects")).toBe("--home-dev-projects--");
		expect(sessionsModule.encodeSessionDirName("/")).toBe("----");
	});

	it("lists sessions for a workspace and skips system messages in the count", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "2024-12-03T14-00-00-000Z_abc.jsonl", [
			header("/work/demo"),
			JSON.stringify({
				type: "message",
				id: "s1",
				parentId: null,
				timestamp: "",
				message: { role: "system", content: "", timestamp: 1 },
			}),
			userMessage("first question"),
			JSON.stringify({
				type: "message",
				id: "a1",
				parentId: "m1",
				timestamp: "",
				message: { role: "assistant", content: [], timestamp: 2 },
			}),
		]);

		const sessions = await sessionsModule.listPiSessions("/work/demo");
		expect(sessions).toHaveLength(1);
		expect(sessions[0]).toMatchObject({ path, firstMessage: "first question", messageCount: 2 });
	});

	it("links a fork to the id in the parent path pi recorded", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		writeSession(dir, "2024-12-03T14-00-00-000Z_parent.jsonl", [header("/work/demo", "parent"), userMessage("base")]);
		writeSession(dir, "2024-12-04T09-00-00-000Z_child.jsonl", [
			header("/work/demo", "child", "/home/u/.pi/agent/sessions/--work-demo--/2024-12-03T14-00-00-000Z_parent.jsonl"),
			userMessage("variant"),
		]);

		const sessions = await sessionsModule.listPiSessions("/work/demo");
		// The link is by id, not by the stored path: the parent may be archived into
		// another directory later without breaking the family.
		expect(sessions.find((entry) => entry.id === "child")?.forkedFrom).toBe("parent");
		expect(sessions.find((entry) => entry.id === "parent")?.forkedFrom).toBeUndefined();
	});

	it("leaves a parent it cannot name alone instead of guessing an id", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		writeSession(dir, "2024-12-04T09-00-00-000Z_child.jsonl", [
			header("/work/demo", "child", "/tmp/somewhere/else.jsonl"),
			userMessage("variant"),
		]);

		const sessions = await sessionsModule.listPiSessions("/work/demo");
		expect(sessions[0]?.forkedFrom).toBeUndefined();
	});

	it("ignores sessions belonging to another workspace", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		writeSession(dir, "2024-12-03T14-00-00-000Z_other.jsonl", [header("/work/elsewhere"), userMessage("hi")]);
		expect(await sessionsModule.listPiSessions("/work/demo")).toEqual([]);
	});

	it("leaves out files that hold no message", async () => {
		// pi writes a session file with the first message and reserves the path
		// before that, but a header alone can also land on disk: a repair, a cut back
		// to the first prompt, a fork nobody used. A row for one read "new session, 0
		// messages" and could not be removed, because the next empty file took its
		// place. The rail lists conversations, so a file with no message is not one.
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		writeSession(dir, "2024-12-03T14-00-00-000Z_empty.jsonl", [header("/work/demo", "empty")]);
		writeSession(dir, "2024-12-03T15-00-00-000Z_system.jsonl", [
			header("/work/demo", "system"),
			JSON.stringify({
				type: "message",
				id: "s1",
				parentId: null,
				timestamp: "",
				message: { role: "system", content: "", timestamp: 1 },
			}),
		]);
		writeSession(dir, "2024-12-03T16-00-00-000Z_real.jsonl", [
			header("/work/demo", "real"),
			userMessage("a real question"),
		]);

		const sessions = await sessionsModule.listPiSessions("/work/demo");
		expect(sessions.map((entry) => entry.id)).toEqual(["real"]);
	});

	it("drops the summary it cached for a file that became empty", async () => {
		// A revert cuts the conversation back to its header. The cache is keyed by
		// size and mtime, so the shortened file must not keep listing the messages it
		// used to hold.
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "cut.jsonl", [header("/work/demo"), userMessage("gone soon")]);
		expect(await sessionsModule.listPiSessions("/work/demo")).toHaveLength(1);

		writeFileSync(path, `${header("/work/demo")}\n`, "utf8");
		expect(await sessionsModule.listPiSessions("/work/demo")).toEqual([]);
	});

	it("marks a turn that never got an answer as unfinished", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		writeSession(dir, "2024-12-03T14-00-00-000Z_abc.jsonl", [header("/work/demo"), userMessage("still working?")]);

		const [session] = await sessionsModule.listPiSessions("/work/demo");
		expect(session?.unfinished).toBe(true);
	});

	it("treats a clean assistant finish as complete and an error as unfinished", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const assistant = (stopReason: string) =>
			JSON.stringify({
				type: "message",
				id: `a-${stopReason}`,
				parentId: "m1",
				timestamp: "",
				message: { role: "assistant", content: [], stopReason, timestamp: 2 },
			});
		writeSession(dir, "2024-12-03T14-00-00-000Z_done.jsonl", [
			header("/work/demo"),
			userMessage("question"),
			assistant("stop"),
		]);
		writeSession(dir, "2024-12-03T15-00-00-000Z_failed.jsonl", [
			header("/work/demo"),
			userMessage("question"),
			assistant("error"),
		]);
		writeSession(dir, "2024-12-03T16-00-00-000Z_aborted.jsonl", [
			header("/work/demo"),
			userMessage("question"),
			assistant("aborted"),
		]);

		const sessions = await sessionsModule.listPiSessions("/work/demo");
		expect(sessions.find((entry) => entry.id === "done")?.unfinished).toBeUndefined();
		expect(sessions.find((entry) => entry.id === "done")?.endedCleanly).toBe(true);
		expect(sessions.find((entry) => entry.id === "failed")?.unfinished).toBe(true);
		// An aborted stop is the user's own stop, so the file fallback leaves it
		// alone — but it is not proof of a clean finish either (see endedCleanly).
		expect(sessions.find((entry) => entry.id === "aborted")?.unfinished).toBeUndefined();
		expect(sessions.find((entry) => entry.id === "aborted")?.endedCleanly).toBeUndefined();
	});
});

describe("deletePiSessions", () => {
	it("deletes several sessions in one call", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const a = writeSession(dir, "a.jsonl", [header("/work/demo")]);
		const b = writeSession(dir, "b.jsonl", [header("/work/demo")]);

		const result = await sessionsModule.deletePiSessions([a, b]);

		expect(result.failed).toEqual([]);
		expect(result.deleted.sort()).toEqual([a, b].sort());
		expect(existsSync(a)).toBe(false);
		expect(existsSync(b)).toBe(false);
	});

	it("refuses to delete the session that is currently open", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const active = writeSession(dir, "active.jsonl", [header("/work/demo")]);
		const other = writeSession(dir, "other.jsonl", [header("/work/demo")]);

		const result = await sessionsModule.deletePiSessions([active, other], active);

		expect(result.deleted).toEqual([other]);
		expect(result.failed).toHaveLength(1);
		expect(result.failed[0].path).toBe(active);
		expect(result.failed[0].error).toMatch(/currently open/i);
		expect(existsSync(active)).toBe(true);
	});

	it("refuses paths outside pi's session storage", async () => {
		const outside = join(agentDir, "secrets.jsonl");
		writeFileSync(outside, "{}\n", "utf8");

		const result = await sessionsModule.deletePiSessions([outside]);

		expect(result.deleted).toEqual([]);
		expect(result.failed[0].error).toMatch(/outside pi's session storage/);
		expect(existsSync(outside)).toBe(true);
	});

	it("refuses nested paths and non-jsonl files inside the sessions root", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		mkdirSync(join(agentDir, "sessions", dir, "nested"), { recursive: true });
		const nested = join(agentDir, "sessions", dir, "nested", "deep.jsonl");
		writeFileSync(nested, "{}\n", "utf8");
		const notJsonl = join(agentDir, "sessions", dir, "notes.txt");
		writeFileSync(notJsonl, "x", "utf8");

		const result = await sessionsModule.deletePiSessions([nested, notJsonl]);

		expect(result.deleted).toEqual([]);
		expect(result.failed).toHaveLength(2);
		expect(existsSync(nested)).toBe(true);
		expect(existsSync(notJsonl)).toBe(true);
	});

	it("treats an already-missing file as deleted so retries are not errors", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "gone.jsonl", [header("/work/demo")]);
		rmSync(path);

		const result = await sessionsModule.deletePiSessions([path]);

		expect(result.deleted).toEqual([path]);
		expect(result.failed).toEqual([]);
	});

	it("de-duplicates repeated paths and reports trash vs permanent counts", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "dup.jsonl", [header("/work/demo")]);

		const result = await sessionsModule.deletePiSessions([path, path]);

		expect(result.deleted).toEqual([path]);
		expect(result.movedToTrash).toBe(1);
		expect(result.permanentlyDeleted).toBe(0);

		const fallback = writeSession(dir, "fallback.jsonl", [header("/work/demo")]);
		trashFallback = true;
		const permanent = await sessionsModule.deletePiSessions([fallback]);
		expect(permanent.deleted).toEqual([fallback]);
		expect(permanent.movedToTrash).toBe(0);
		expect(permanent.permanentlyDeleted).toBe(1);
	});

	it("continues the batch when one path fails validation", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const good = writeSession(dir, "good.jsonl", [header("/work/demo")]);

		const result = await sessionsModule.deletePiSessions(["/etc/passwd", good]);

		expect(result.deleted).toEqual([good]);
		expect(result.failed).toHaveLength(1);
		expect(existsSync(good)).toBe(false);
	});
});

describe("archive and restore", () => {
	const dirName = () => sessionsModule.encodeSessionDirName("/work/demo");
	const archivedFile = (file: string) => join(agentDir, "sessions", dirName(), ".archive", file);

	it("archives a session out of the listing and puts it back", async () => {
		const path = writeSession(dirName(), "2024-12-03T14-00-00-000Z_abc.jsonl", [
			header("/work/demo"),
			userMessage("put me away"),
		]);
		const before = statSync(path).mtimeMs;

		const archived = await sessionsModule.archivePiSessions([path]);
		expect(archived.failed).toEqual([]);
		expect(archived.moved).toEqual([path]);
		expect(existsSync(path)).toBe(false);
		expect(existsSync(archivedFile("2024-12-03T14-00-00-000Z_abc.jsonl"))).toBe(true);
		// pi's own picker only scans the workspace folder itself, so the session has
		// to disappear from its listing as well.
		expect(await sessionsModule.listPiSessions("/work/demo")).toEqual([]);

		const hidden = await sessionsModule.listArchivedPiSessions("/work/demo");
		expect(hidden).toHaveLength(1);
		expect(hidden[0]).toMatchObject({ firstMessage: "put me away" });
		// The move must not make a restored session look freshly used.
		expect(statSync(archivedFile("2024-12-03T14-00-00-000Z_abc.jsonl")).mtimeMs).toBe(before);

		const restored = await sessionsModule.restorePiSessions([hidden[0]!.path]);
		expect(restored.failed).toEqual([]);
		expect(restored.moved).toEqual([hidden[0]!.path]);
		expect(await sessionsModule.listArchivedPiSessions("/work/demo")).toEqual([]);
		expect((await sessionsModule.listPiSessions("/work/demo"))[0]).toMatchObject({
			path,
			firstMessage: "put me away",
		});
	});

	it("treats a session without a file yet as archived", async () => {
		// An untouched new session only exists in pi's memory. It still leaves the
		// list, the same way an already-missing file counts as deleted.
		const dir = join(agentDir, "sessions", dirName());
		mkdirSync(dir, { recursive: true });
		const reserved = join(dir, "reserved.jsonl");

		const result = await sessionsModule.archivePiSessions([reserved]);

		expect(result.failed).toEqual([]);
		expect(result.moved).toEqual([reserved]);
		expect(existsSync(join(dir, ".archive", "reserved.jsonl"))).toBe(false);
	});

	it("refuses to restore a session that is not archived", async () => {
		const path = writeSession(dirName(), "live.jsonl", [header("/work/demo")]);

		const result = await sessionsModule.restorePiSessions([path]);

		expect(result.moved).toEqual([]);
		expect(result.failed[0]!.error).toMatch(/not archived/i);
	});

	it("refuses to archive paths outside pi's session storage", async () => {
		const outside = join(agentDir, "outside.jsonl");
		writeFileSync(outside, "{}\n", "utf8");

		const result = await sessionsModule.archivePiSessions([outside]);

		expect(result.moved).toEqual([]);
		expect(result.failed[0]!.error).toMatch(/outside pi's session storage/);
		expect(existsSync(outside)).toBe(true);
	});

	it("keeps an archived session renamable", async () => {
		const path = writeSession(dirName(), "named.jsonl", [header("/work/demo"), userMessage("hi")]);
		await sessionsModule.archivePiSessions([path]);

		sessionsModule.renamePiSession(archivedFile("named.jsonl"), "Pending cleanup");

		expect((await sessionsModule.listArchivedPiSessions("/work/demo"))[0]).toMatchObject({
			name: "Pending cleanup",
		});
	});
});

describe("session rename", () => {
	it("appends a session_info entry that the listing then prefers", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "rename.jsonl", [header("/work/demo"), userMessage("original first message")]);

		sessionsModule.renamePiSession(path, "Refactor auth module");

		const sessions = await sessionsModule.listPiSessions("/work/demo");
		expect(sessions[0]).toMatchObject({ path, name: "Refactor auth module" });
		expect(sessions[0]!.firstMessage).toBe("original first message");
	});

	it("keeps the file valid JSONL with the new entry parented to the previous one", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "chain.jsonl", [header("/work/demo"), userMessage("hi")]);

		sessionsModule.renamePiSession(path, "first name");
		sessionsModule.renamePiSession(path, "second name");

		const lines = readFileSync(path, "utf8").trim().split("\n");
		expect(
			lines.every((line) => {
				try {
					JSON.parse(line);
					return true;
				} catch {
					return false;
				}
			}),
		).toBe(true);

		const entries = lines.map(
			(line) => JSON.parse(line) as { type: string; id?: string; parentId?: string; name?: string },
		);
		const infos = entries.filter((entry) => entry.type === "session_info");
		expect(infos).toHaveLength(2);
		expect(infos[1]).toMatchObject({ name: "second name", parentId: infos[0]!.id });
		// The last decision wins when listing.
		expect((await sessionsModule.listPiSessions("/work/demo"))[0]!.name).toBe("second name");
	});

	it("repairs a file that lacks a trailing newline before appending", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "nonl.jsonl", [header("/work/demo"), userMessage("hi")]);
		// Strip the trailing newline the helper adds, mimicking an interrupted write.
		writeFileSync(path, readFileSync(path, "utf8").trimEnd(), "utf8");

		sessionsModule.renamePiSession(path, "named");

		const lines = readFileSync(path, "utf8").trim().split("\n");
		for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
		expect((await sessionsModule.listPiSessions("/work/demo"))[0]!.name).toBe("named");
	});

	it("refuses to touch files outside pi's session storage", () => {
		expect(() => sessionsModule.renamePiSession("/etc/hosts", "nope")).toThrow(/outside pi's session storage/);
	});

	it("reports a missing session instead of creating one", () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		mkdirSync(join(agentDir, "sessions", dir), { recursive: true });
		const missing = join(agentDir, "sessions", dir, "gone.jsonl");
		expect(() => sessionsModule.renamePiSession(missing, "x")).toThrow(/not found/);
	});
});

describe("taking a prompt back", () => {
	function conversation(): string[] {
		const message = (id: string, parentId: string | null, role: string, content: unknown): string =>
			JSON.stringify({ type: "message", id, parentId, timestamp: "", message: { role, content, timestamp: 1 } });
		return [
			header("/work/demo"),
			message("u1", null, "user", [{ type: "text", text: "first" }]),
			message("a1", "u1", "assistant", [{ type: "text", text: "first reply" }]),
			message("u2", "a1", "user", [{ type: "text", text: "second" }]),
			message("a2", "u2", "assistant", [{ type: "text", text: "second reply" }]),
		];
	}

	it("cuts the prompt and its reply out of the file, keeping the header", () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "2024-12-03T14-00-00-000Z_abc.jsonl", conversation());

		const cut = sessionsModule.rewriteSessionAfterRevert(path, "u2");
		expect(cut.removed).toBe(true);

		const entries = readFileSync(path, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { type: string; id?: string });
		expect(entries.map((entry) => (entry.type === "session" ? "header" : entry.id))).toEqual(["header", "u1", "a1"]);
	});

	it("keeps a backup until the caller commits, so a refused reload can undo the cut", () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "2024-12-03T14-00-00-000Z_abc.jsonl", conversation());
		const original = readFileSync(path, "utf8");

		const cut = sessionsModule.rewriteSessionAfterRevert(path, "u2");
		expect(readFileSync(`${path}.revert-bak`, "utf8")).toBe(original);
		void cut.restore();
		expect(readFileSync(path, "utf8")).toBe(original);
		expect(existsSync(`${path}.revert-bak`)).toBe(false);
	});

	it("leaves the file untouched when the message is not in it", () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "2024-12-03T14-00-00-000Z_abc.jsonl", conversation());
		const original = readFileSync(path, "utf8");

		expect(sessionsModule.rewriteSessionAfterRevert(path, "gone").removed).toBe(false);
		expect(readFileSync(path, "utf8")).toBe(original);
	});

	it("refuses files outside pi's session storage", () => {
		expect(() => sessionsModule.rewriteSessionAfterRevert("/etc/hosts", "u1")).toThrow(/outside pi's session storage/);
	});
});

describe("session header repair", () => {
	it("restores a header for a file whose entries start with a message", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		// Simulate the real failure: every entry is a message, no `session` record.
		const path = writeSession(dir, "2024-12-03T14-00-00-000Z_abc.jsonl", [userMessage("lost header")]);

		const result = sessionsModule.repairSessionHeader(path);

		expect(result.repaired).toBe(true);
		const lines = readFileSync(path, "utf8").trim().split("\n");
		const first = JSON.parse(lines[0]!) as { type: string; id: string; cwd: string; version: number };
		expect(first.type).toBe("session");
		expect(first.version).toBe(3);
		expect(first.id).toBe("abc");
		expect(first.cwd).toBe("/work/demo");
		// The original entry is preserved unchanged after the header.
		expect(JSON.parse(lines[1]!)).toMatchObject({ type: "message" });
		expect(lines).toHaveLength(2);
	});

	it("prefers the workspace hint: dashes in a folder name are not decodable", async () => {
		// Recovering the cwd from `--work-my-project--` reads every `-` as a
		// separator and would name a workspace whose listing filters this file out.
		const dir = sessionsModule.encodeSessionDirName("/work/my-project");
		const path = writeSession(dir, "2024-12-03T14-00-00-000Z_abc.jsonl", [userMessage("lost header")]);

		const result = sessionsModule.repairSessionHeader(path, "/work/my-project");

		expect(result.repaired).toBe(true);
		const sessions = await sessionsModule.listPiSessions("/work/my-project");
		expect(sessions).toHaveLength(1);
		expect(sessions[0]!.messageCount).toBe(1);
	});

	it("keeps every message and leaves the session listable", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "many.jsonl", [userMessage("one"), userMessage("two"), userMessage("three")]);

		sessionsModule.repairSessionHeader(path);

		const sessions = await sessionsModule.listPiSessions("/work/demo");
		expect(sessions).toHaveLength(1);
		expect(sessions[0]!.messageCount).toBe(3);
		expect(sessions[0]!.firstMessage).toBe("one");
	});

	it("does nothing when the file already has a header", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "ok.jsonl", [header("/work/demo"), userMessage("hi")]);
		const before = readFileSync(path, "utf8");

		const result = sessionsModule.repairSessionHeader(path);

		expect(result.repaired).toBe(false);
		expect(readFileSync(path, "utf8")).toBe(before);
	});

	it("leaves a file it cannot parse untouched", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		mkdirSync(join(agentDir, "sessions", dir), { recursive: true });
		const path = join(agentDir, "sessions", dir, "bad.jsonl");
		writeFileSync(path, "not json at all\n", "utf8");

		const result = sessionsModule.repairSessionHeader(path);

		expect(result.repaired).toBe(false);
		expect(readFileSync(path, "utf8")).toBe("not json at all\n");
	});

	it("refuses paths outside pi's session storage", () => {
		expect(() => sessionsModule.repairSessionHeader("/etc/hosts")).toThrow(/outside pi's session storage/);
	});
});

describe("deleting the open session", () => {
	it("refuses while it is still the open one", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const active = writeSession(dir, "open.jsonl", [header("/work/demo")]);
		const result = await sessionsModule.deletePiSessions([active], active);
		expect(result.deleted).toEqual([]);
		expect(result.failed[0]!.error).toMatch(/currently open/i);
	});

	it("deletes it once another session is open", async () => {
		// The sidebar closes the open session (starting a fresh one) before asking,
		// so by the time this runs the target is no longer active.
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const previous = writeSession(dir, "previous.jsonl", [header("/work/demo")]);
		const fresh = writeSession(dir, "fresh.jsonl", [header("/work/demo")]);

		const result = await sessionsModule.deletePiSessions([previous], fresh);

		expect(result.failed).toEqual([]);
		expect(result.deleted).toEqual([previous]);
		expect(existsSync(previous)).toBe(false);
	});
});

describe("reading a session for the preview", () => {
	const assistant = (text: string) =>
		JSON.stringify({
			type: "message",
			id: "a1",
			parentId: "m1",
			timestamp: "2024-12-03T14:00:02.000Z",
			message: {
				role: "assistant",
				content: [{ type: "text", text }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude",
				usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } },
				stopReason: "stop",
				timestamp: 1_733_234_402_000,
			},
		});

	const compaction = (summary: string) =>
		JSON.stringify({
			type: "compaction",
			id: "c1",
			parentId: "a1",
			timestamp: "2024-12-03T14:00:03.000Z",
			summary,
			firstKeptEntryId: "m1",
			tokensBefore: 1234,
		});

	it("replays the conversation entries a transcript renders", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "preview.jsonl", [
			header("/work/demo"),
			userMessage("old question"),
			assistant("old answer"),
			// Model changes describe the session, not its transcript.
			JSON.stringify({
				type: "model_change",
				id: "x1",
				parentId: "a1",
				timestamp: "2024-12-03T14:00:03.000Z",
				provider: "openai",
				modelId: "gpt",
			}),
			compaction("earlier context"),
		]);

		const messages = await sessionsModule.readPiSessionMessages(path);

		expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "compactionSummary"]);
		expect(messages[2]).toMatchObject({ summary: "earlier context", tokensBefore: 1234 });
	});

	it("reads an archived session without moving it back", async () => {
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "hidden.jsonl", [header("/work/demo"), userMessage("archived question")]);
		await sessionsModule.archivePiSessions([path]);
		const archived = join(agentDir, "sessions", dir, ".archive", "hidden.jsonl");

		const messages = await sessionsModule.readPiSessionMessages(archived);

		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({ role: "user" });
		expect(existsSync(archived)).toBe(true);
	});

	it("refuses paths outside pi's session storage", async () => {
		await expect(sessionsModule.readPiSessionMessages("/etc/hosts")).rejects.toThrow(/outside pi's session storage/);
	});
});

describe("reading a session's usage entries", () => {
	const billed = (provider: string, model: string, total: number) =>
		JSON.stringify({
			type: "message",
			id: `a-${model}`,
			parentId: null,
			timestamp: "2024-12-03T14:00:02.000Z",
			message: {
				role: "assistant",
				content: [],
				provider,
				model,
				usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: total } },
				stopReason: "stop",
			},
		});

	/** The one assertion the usage dialog depends on: the model survives the read. */
	const authorOf = (entry: unknown): string => {
		const message = (entry as { message?: { provider?: string; model?: string } }).message;
		return `${message?.provider}/${message?.model}`;
	};

	it("keeps the entries that carry a usage object and drops the rest", async () => {
		// The dialog needs the model attribution, not the conversation: a session
		// file is mostly message text, and copying every line into the renderer to
		// throw most of it away is the cost this reader avoids.
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const path = writeSession(dir, "usage.jsonl", [
			header("/work/demo"),
			userMessage("question"),
			billed("anthropic", "claude", 0.01),
			billed("openai", "gpt", 0.02),
			JSON.stringify({
				type: "compaction",
				id: "c1",
				parentId: "a1",
				summary: "summary",
				firstKeptEntryId: "m1",
				tokensBefore: 10,
				usage: { input: 5, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 6, cost: { total: 0.003 } },
			}),
			JSON.stringify({
				type: "usage",
				id: "u1",
				kind: "cache_warm",
				provider: "anthropic",
				model: "claude",
				usage: { input: 0, output: 0, cacheRead: 50, cacheWrite: 0, totalTokens: 50, cost: { total: 0.001 } },
			}),
			JSON.stringify({ type: "model_change", id: "x1", provider: "openai", modelId: "gpt" }),
			// A partially written trailing line is normal while pi is running.
			'{"type":"message","id":"a9","message":{"role":"assistant","usa',
		]);

		const entries = await sessionsModule.readPiSessionUsageEntries(path);

		expect(entries.map((entry) => (entry as { type: string }).type)).toEqual([
			"message",
			"message",
			"compaction",
			"usage",
		]);
		expect(entries.slice(0, 2).map(authorOf)).toEqual(["anthropic/claude", "openai/gpt"]);
	});

	it("refuses a path outside pi's storage and a missing file", async () => {
		await expect(sessionsModule.readPiSessionUsageEntries("/etc/hosts")).rejects.toThrow(
			/outside pi's session storage/,
		);
		const dir = sessionsModule.encodeSessionDirName("/work/demo");
		const missing = join(agentDir, "sessions", dir, "absent.jsonl");
		await expect(sessionsModule.readPiSessionUsageEntries(missing)).rejects.toThrow(/Session not found/);
	});
});
