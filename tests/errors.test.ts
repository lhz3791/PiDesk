/**
 * Error text shown to the user.
 *
 * Notices are rendered verbatim, so anything that reaches `errorMessage()` must be
 * a sentence a person can read without an extra `Error:` label on top.
 */
import { describe, expect, it } from "vitest";

import { errorMessage, stripAnsi } from "../src/shared/domain/errors";
import { presentError, presentErrorText } from "../src/renderer/src/shared/lib/error-display";

describe("errorMessage", () => {
	it("strips the Error label", () => {
		expect(errorMessage(new Error("Error: Nothing to compact"))).toBe("Nothing to compact");
	});

	it("leaves a plain message alone", () => {
		expect(errorMessage(new Error("pi is not running"))).toBe("pi is not running");
	});

	it("stringifies values that are not Errors", () => {
		expect(errorMessage("boom")).toBe("boom");
		expect(errorMessage(undefined)).toBe("undefined");
	});

	it("strips ANSI color and control sequences from diagnostics", () => {
		const raw = "\u001b[2m2026-12-22T14:42:59.875Z\u001b[0m \u001b[31mERROR\u001b[0m codex_core: boom\r\n";
		expect(stripAnsi(raw)).toBe("2026-12-22T14:42:59.875Z ERROR codex_core: boom\n");
		expect(errorMessage(new Error(`Error: ${raw}`))).toBe("2026-12-22T14:42:59.875Z ERROR codex_core: boom\n");
		expect(stripAnsi("\u001b]0;title\u0007ok \u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\")).toBe(
			"ok link",
		);
	});
});

describe("presentError", () => {
	it.each([
		["pi", "Pi"],
		["codex", "Codex CLI"],
		["opencode", "OpenCode"],
		["claude", "Claude Code"],
		["gemini", "Gemini CLI"],
	] as const)("names the requested %s kernel on an unlabeled startup failure", (id, name) => {
		const failure = presentError("Could not start ACP harness /home/pi/bin/agent", undefined, id);
		expect(failure?.message).toBe(`${name} 未安装或无法启动`);
		expect(failure?.detail).not.toContain("CLI CLI");
		expect(presentErrorText("executable missing", id)).toContain(name);
	});

	it("localizes sign-in requests without confusing rejected credentials or proxy failures", () => {
		expect(presentErrorText("Authentication required", "grok")).toContain("登录或连接模型");
		expect(presentError("JSON-RPC error -32000: Authentication required")?.message).toBe("登录或连接模型");
		expect(presentError("Invalid API key")?.message).toBe("身份认证失败");
		expect(presentError("Proxy authentication required")?.message).not.toBe("登录或连接模型");
	});

	it("does not guess Pi when no kernel can be identified", () => {
		expect(presentError("executable missing")?.message).toBe("命令行工具未安装或无法启动");
		expect(presentError("Could not start ACP harness /home/pi/bin/opencode")?.message).toContain("OpenCode");
		expect(presentError("Codex CLI is not installed")?.message).toContain("Codex CLI");
	});

	it("maps OpenCode and Codex failures to friendly Chinese messages without leaking raw text", () => {
		const ocMissing = presentError("Invalid params: session not found: ses_d62199adcffeG9EOmYFzY5Q2jO");
		expect(ocMissing?.message).toBe("该会话已不存在");
		expect(ocMissing?.detail).not.toContain("Invalid params");
		expect(ocMissing?.detail).not.toContain("ses_d62199adcffeG9EOmYFzY5Q2jO");

		const ocCli = presentError("OpenCode CLI is not installed on this machine.");
		expect(ocCli?.message).toContain("OpenCode");
		expect(ocCli?.message).toContain("未安装或无法启动");

		const ocGui = presentError("OpenCode desktop GUI binary was found, but its CLI is missing.");
		expect(ocGui?.message).toContain("OpenCode");
		expect(ocGui?.message).toContain("未安装或无法启动");

		const ocTimeout = presentError("OpenCode API timed out");
		expect(ocTimeout?.message).toBe("请求超时");

		const codexLock = presentError("thread 01a29dde-9ed3-7150-829b-070b20a7444d already has an active writer");
		expect(codexLock?.message).toBe("该 Codex 会话正被其他进程占用");
		expect(codexLock?.detail).not.toContain("already has an active writer");
		expect(codexLock?.detail).not.toContain("01a29dde");

		expect(presentError("Codex thread retained by PiDesk")).toEqual({
			message: "PiDesk 尚未释放该 Codex 会话",
			detail: "请稍后重试，当前回复可以继续生成。",
		});

		const codexRollout = presentError("no rollout found for thread id 01a29dde");
		expect(codexRollout?.message).toBe("该会话已不存在");
	});

	it("does not treat every Codex storage conflict as evidence of another writer", () => {
		const conflict = presentError("thread-store conflict: stale revision for thread abc");
		expect(conflict?.message).toBe("操作未能完成");
		expect(conflict?.detail).not.toContain("thread-store");
	});

	it("suppresses benign internal cancellation errors", () => {
		expect(presentError("Session switch superseded")).toBeNull();
		expect(presentError("Session changed")).toBeNull();
	});

	it("hides unclassified raw technical errors, stack traces, JSON dumps, and absolute paths", () => {
		for (const raw of [
			"TypeError: Cannot read properties of undefined (reading 'foo')\n    at bar.ts:12:3",
			'{"code":-32600,"message":"something broke"}',
			"Internal error: SQLITE_BUSY database is locked",
			"Failed to read /home/user/.config/opencode/opencode.jsonc",
			"Failed to open C:\\Users\\lhz19\\.config\\opencode\\opencode.jsonc",
		]) {
			const presented = presentError(raw);
			expect(presented?.message).toBe("操作未能完成");
			expect(presented?.detail).toContain("意外错误");
			expect(presentErrorText(new Error(raw))).not.toContain("SQLITE_");
			expect(presentErrorText(new Error(raw))).not.toContain("TypeError");
			expect(presentErrorText(new Error(raw))).not.toContain("lhz19");
		}
	});

	it("keeps short plain human messages intact", () => {
		expect(presentError("cannot open")).toEqual({ message: "cannot open" });
	});

	it("preserves caller action titles while translating raw detail errors", () => {
		const wrapped = presentError("无法打开该会话", "Invalid params: session not found: ses_123");
		expect(wrapped?.message).toBe("无法打开该会话");
		expect(wrapped?.detail).toContain("该会话已不存在");
		expect(wrapped?.detail).not.toContain("Invalid params");
		expect(wrapped?.detail).not.toContain("ses_123");
	});
});
