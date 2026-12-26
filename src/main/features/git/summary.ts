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

/** Only completed assistant answers may reach git, even if the CLI exits zero. */
function answer(harness: CommitTarget["harness"], stdout: string): string {
	if (harness === "pi") return stdout;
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
	return text;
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
	return answer(target.harness, stdout);
}
