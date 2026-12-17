/**
 * Error logging behaviour: the main process's on-disk log format and its
 * fail-safety, and the renderer's last-ditch reporting (throttle, window
 * handlers, crash screen).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatLogEntry, initErrorLog, logError, logInfo } from "../src/main/platform/logger";
import { CrashScreen } from "../src/renderer/src/app/error-boundary";
import { installErrorReporting, reportAllowed } from "../src/renderer/src/app/error-report";

describe("error log", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pidesk-log-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("formats one entry per line with a stamp, scope and message", () => {
		const entry = formatLogEntry(new Date("2026-11-05T09:12:33.456Z"), "pi", "pi exited with code 1");
		expect(entry).toBe("2026-11-05T09:12:33.456Z [error] pi: pi exited with code 1\n");
	});

	it("indents stack frames and detail without repeating the message", () => {
		const error = new Error("boom");
		error.stack = "Error: boom\n    at a.ts:1\n    at b.ts:2";
		const entry = formatLogEntry(new Date(0), "renderer", error, "session /a.jsonl\nstderr tail");
		expect(entry).toContain("[error] renderer: boom");
		// The stack's first line only repeats the message; frames are kept, with
		// the entry's two-space indent added to V8's own four.
		expect(entry).toContain("at a.ts:1");
		expect(entry.split("\n")[1]).toBe("      at a.ts:1");
		expect(entry).toContain("  session /a.jsonl");
		expect(entry).toContain("  stderr tail");
	});

	it("writes entries to the file the log was pointed at", () => {
		initErrorLog(dir);
		logError("pi", "crashed", "stderr");
		logInfo("app", "PiDesk 0.1.0 starting");
		const contents = readFileSync(join(dir, "main.log"), "utf8");
		expect(contents).toContain("[error] pi: crashed\n  stderr");
		expect(contents).toContain("[info] app: PiDesk 0.1.0 starting");
	});

	it("rotates the file once it grows past the cap, keeping one generation", () => {
		initErrorLog(dir);
		writeFileSync(join(dir, "main.log"), "x".repeat(2 * 1024 * 1024));
		logError("pi", "after rotation");
		expect(existsSync(join(dir, "main.log.prev"))).toBe(true);
		expect(readFileSync(join(dir, "main.log"), "utf8")).toContain("after rotation");
	});

	it("never throws when the log directory cannot exist", () => {
		// A path whose parent is a file: mkdir and every later append must fail
		// without the failure reaching the caller — logging must stay quieter
		// than the error it records.
		const blocker = join(mkdtempSync(join(tmpdir(), "pidesk-log-block-")), "file");
		writeFileSync(blocker, "");
		expect(() => initErrorLog(join(blocker, "logs"))).not.toThrow();
		expect(() => logError("pi", "lost")).not.toThrow();
		rmSync(blocker, { force: true });
	});
});

describe("renderer error reporting", () => {
	it("throttles reports to one per gap", () => {
		expect(reportAllowed(Number.NEGATIVE_INFINITY, 1000)).toBe(true);
		expect(reportAllowed(1000, 1200)).toBe(false);
		expect(reportAllowed(1000, 1250)).toBe(true);
	});

	it("reports window errors and unhandled rejections to the bridge", () => {
		vi.useFakeTimers();
		const report = vi.fn();
		vi.stubGlobal("window", { pi: { reportRendererError: report } });
		vi.spyOn(Date, "now").mockReturnValue(1000);
		const listeners = new Map<string, (event: never) => void>();
		const target = {
			addEventListener: (type: string, listener: (event: never) => void) => listeners.set(type, listener),
		};
		installErrorReporting(target as unknown as Window);

		listeners.get("error")!({ error: new Error("boom"), message: "Uncaught Error: boom" } as never);
		expect(report).toHaveBeenCalledWith("boom", expect.stringContaining("at "));

		vi.spyOn(Date, "now").mockReturnValue(1300);
		listeners.get("unhandledrejection")!({ reason: "plain string failure" } as never);
		expect(report).toHaveBeenLastCalledWith("plain string failure", undefined);

		// Inside the gap the second failure is dropped: a rejecting invoke in a
		// loop must not spin IPC and disk.
		vi.spyOn(Date, "now").mockReturnValue(1350);
		listeners.get("unhandledrejection")!({ reason: new Error("repeat") } as never);
		expect(report).toHaveBeenCalledTimes(2);

		vi.unstubAllGlobals();
		vi.useRealTimers();
	});
});

describe("crash screen", () => {
	it("renders the shell failure with the log pointer and a way out", () => {
		const html = renderToStaticMarkup(createElement(CrashScreen, { message: "boom at Transcript" }));
		// Chinese is the default locale.
		expect(html).toContain("界面遇到了错误");
		expect(html).toContain("错误已写入应用日志");
		expect(html).toContain("重新加载");
		expect(html).toContain("boom at Transcript");
	});
});
