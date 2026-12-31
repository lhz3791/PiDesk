import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { harnessDisplayName } from "@shared/domain/harness";
import type { DefaultModel, PiRuntimeInfo } from "@shared/protocol/types";
import { MAX_BUFFER } from "./git";

const exec = promisify(execFile);

/** Private snapshot supplied by the native session registry. */
export type CommitTarget = {
	model: DefaultModel;
} & (
	| { harness: "pi"; runtime: PiRuntimeInfo }
	| { harness: "opencode"; runtime: { executable: string; protocol: "acp" } }
	| { harness: "grok"; runtime: { executable: string; protocol: "acp" } }
	| { harness: "codex"; runtime: { executable: string; protocol: "codex-app-server" } }
);

interface Invocation {
	file: string;
	args: string[];
	env?: NodeJS.ProcessEnv;
}

// Node cannot exec a Windows npm shim directly. Keep model IDs and the
// snapshot out of cmd.exe by invoking the corresponding package entry point.
function cli(file: string, harness: "opencode" | "codex", args: string[]): Invocation {
	if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(file)) return { file, args };
	const modules = join(dirname(file), "node_modules");
	if (harness === "opencode") {
		const binary = join(modules, "@opencode/cli/bin/opencode.exe");
		if (existsSync(binary)) return { file: binary, args };
	}
	const script = join(modules, harness === "codex" ? "@openai/codex/bin/codex.js" : "opencode-ai/bin/opencode");
	if (!existsSync(script)) throw new Error(`Cannot locate the CLI for ${file}`);
	return { file: process.execPath, args: [script, ...args] };
}

// Preserve providers supplied through the environment as well as config files.
function openCodeEnvironment(): NodeJS.ProcessEnv {
	const content = process.env.OPENCODE_CONFIG_CONTENT;
	const config = content ? (JSON.parse(content) as Record<string, unknown>) : {};
	// A shared server would write to the user's session database.
	return {
		...process.env,
		OPENCODE_DB: ":memory:",
		OPENCODE_CONFIG_CONTENT: JSON.stringify({
			...config,
			permission: { "*": "deny" },
			share: "disabled",
			autoupdate: false,
		}),
	};
}

function invocation({ harness, runtime, model }: CommitTarget): Invocation {
	if (!model?.id || !model.provider) throw new Error("No model selected for this session");
	switch (harness) {
		case "pi":
			return {
				file: runtime.nodePath,
				args: [
					runtime.cliPath,
					"--print",
					"--no-session",
					"--no-tools",
					"--no-mcp",
					"--no-context-files",
					"--thinking",
					"off",
					"--provider",
					model.provider,
					"--model",
					model.id,
					"Write the commit message from the snapshot on stdin.",
				],
			};
		case "codex":
			if (runtime.protocol !== "codex-app-server") break;
			return cli(runtime.executable, harness, [
				"exec",
				"--ephemeral",
				"--json",
				"--sandbox",
				"read-only",
				"--disable",
				"shell_tool",
				"-c",
				'web_search="disabled"',
				"-c",
				`model_provider=${JSON.stringify(model.provider)}`,
				"--model",
				model.id,
				"-",
			]);
		case "opencode":
			if (runtime.protocol !== "acp") break;
			return {
				...cli(runtime.executable, harness, [
					"run",
					"--standalone",
					"--format",
					"json",
					"--title",
					"Git commit",
					"--model",
					`${model.provider}/${model.id}`,
				]),
				env: openCodeEnvironment(),
			};
		case "grok":
			if (runtime.protocol !== "acp") break;
			return {
				file: runtime.executable,
				args: ["-p", "--output-format", "json", "--no-memory", "--no-plan", "--no-subagents", "--model", model.id],
			};
	}
	throw new Error("Unsupported commit target");
}

interface OutputEvent {
	type: string;
	item?: { type: string; text?: string };
	part?: { text?: string; reason?: string };
	message?: string;
	error?: { message?: string; data?: { message?: string } };
}

interface GrokResult {
	type?: string;
	is_error?: boolean;
	stopReason?: string;
	result?: string;
	text?: string;
	message?: string;
	error?: string;
	sessionId?: string;
	session_id?: string;
}

/** Only completed assistant answers may reach git, even if the CLI exits zero. */
function answer(harness: CommitTarget["harness"], stdout: string): { text: string; sessionId?: string } {
	if (harness === "pi") return { text: stdout };
	if (harness === "grok") {
		const trimmed = stdout.trim();
		if (!trimmed) throw new Error(`${harnessDisplayName(harness)} did not finish generating the message`);
		const parsed = JSON.parse(trimmed) as GrokResult;
		if (parsed.type === "error" || parsed.is_error) {
			throw new Error(parsed.error || parsed.message || "Generation failed");
		}
		if (parsed.stopReason !== "end_turn") {
			throw new Error(`${harnessDisplayName(harness)} did not finish generating the message`);
		}
		return {
			text: parsed.result ?? parsed.text ?? "",
			sessionId: parsed.sessionId ?? parsed.session_id,
		};
	}
	let text = "";
	let complete = false;
	for (const line of stdout.split("\n")) {
		if (!line.trim()) continue;
		const event = JSON.parse(line) as OutputEvent;
		if (event.type === "error" || event.type === "turn.failed") {
			throw new Error(event.error?.data?.message || event.error?.message || event.message || "Generation failed");
		}
		if (harness === "codex") {
			if (event.type === "item.completed" && event.item?.type === "agent_message") text = event.item.text ?? "";
			if (event.type === "turn.completed") complete = true;
		} else {
			if (event.type === "text") text += event.part?.text ?? "";
			if (event.type === "step_finish") complete = event.part?.reason === "stop";
		}
	}
	if (!complete) throw new Error(`${harnessDisplayName(harness)} did not finish generating the message`);
	return { text };
}

export async function summarizeLocal(target: CommitTarget, cwd: string, prompt: string): Promise<string> {
	const { file, args, env } = invocation(target);
	const run = exec(file, args, {
		cwd,
		env,
		windowsHide: true,
		timeout: 120_000,
		killSignal: "SIGKILL",
		maxBuffer: MAX_BUFFER,
	});
	// Large diffs can exceed argv limits and should never appear in process listings.
	run.child.stdin?.on("error", () => undefined).end(prompt);
	const { stdout } = await run;
	const parsed = answer(target.harness, stdout);
	if (target.harness === "grok" && parsed.sessionId && /^[A-Za-z0-9_-]{1,128}$/.test(parsed.sessionId)) {
		// Clean up the ephemeral commit-message session so it does not clutter history.
		await exec(target.runtime.executable, ["sessions", "delete", parsed.sessionId], {
			cwd,
			windowsHide: true,
			timeout: 10_000,
		}).catch(() => undefined);
	}
	return parsed.text;
}
