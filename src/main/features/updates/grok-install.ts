import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { KernelAddProblem } from "@shared/protocol/types";
import { grokHomeDir } from "../../platform/grok-config";
import { fetchBytes } from "./app-update";

const exec = promisify(execFile);

const GROK_INSTALLER_BASES = [
	"https://x.ai/cli",
	"https://storage.googleapis.com/grok-build-public-artifacts/cli",
] as const;

const SCRIPT_TIMEOUT_MS = 20_000;
const MAX_SCRIPT_BYTES = 512 * 1024;
const INSTALL_TIMEOUT_MS = 600_000;

export interface GrokInstallerTarget {
	script: "install.sh" | "install.ps1";
	runner: "bash" | "powershell.exe";
	args: (file: string) => string[];
}

export function grokInstallerTarget(platform: NodeJS.Platform): GrokInstallerTarget | undefined {
	if (platform === "linux" || platform === "darwin") {
		return {
			script: "install.sh",
			runner: "bash",
			args: (file) => [file],
		};
	}
	if (platform === "win32") {
		return {
			script: "install.ps1",
			runner: "powershell.exe",
			args: (file) => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
		};
	}
	return undefined;
}

function occupied(path: string) {
	try {
		lstatSync(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

function errorText(error: unknown): string {
	const parts = [String(error)];
	if (error && typeof error === "object") {
		const rec = error as { stdout?: unknown; stderr?: unknown };
		if (typeof rec.stdout === "string" && rec.stdout) parts.push(rec.stdout);
		if (typeof rec.stderr === "string" && rec.stderr) parts.push(rec.stderr);
	}
	return parts.join("\n");
}

function classifyError(error: unknown): KernelAddProblem {
	const text = errorText(error);
	if (/EACCES|EPERM|permission denied|access is denied/i.test(text)) return "permission";
	if (/ENOSPC|EDQUOT|no space left|disk quota exceeded|Unknown system error -122/i.test(text)) return "space";
	if (/EEXIST/.test(text)) return "conflict";
	if (/failed to run/i.test(text)) return "verify";
	if (
		/ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|CERT_|network|abort|timeout|HTTP 5\d\d|failed to fetch|binary download failed|Could not resolve host/i.test(
			text,
		)
	)
		return "network";
	return "failed";
}

async function fetchOfficialInstaller(script: GrokInstallerTarget["script"]): Promise<Uint8Array> {
	let lastError: unknown;
	for (const baseUrl of GROK_INSTALLER_BASES) {
		try {
			const bytes = await fetchBytes(`${baseUrl}/${script}`, SCRIPT_TIMEOUT_MS, MAX_SCRIPT_BYTES);
			if (bytes.byteLength === 0) {
				lastError = new Error("Empty installer script");
				continue;
			}
			return bytes;
		} catch (error) {
			lastError = error;
		}
	}
	throw new Error(`network: Could not fetch official Grok installer: ${String(lastError)}`);
}

/** Downloads and runs xAI's official Grok Build installer script to stay aligned with upstream layout. */
export async function addGrokCli(): Promise<KernelAddProblem | undefined> {
	const target = grokInstallerTarget(process.platform);
	if (!target) return "failed";

	const home = homedir();
	const names = process.platform === "win32" ? ["grok", "grok.exe", "grok.cmd", "grok.ps1"] : ["grok"];
	const binDirs = [join(home, ".grok", "bin"), join(grokHomeDir(), "bin"), join(home, ".local", "bin")];

	try {
		if (binDirs.some((dir) => names.some((name) => occupied(join(dir, name))))) {
			return "conflict";
		}
	} catch (error) {
		return classifyError(error);
	}

	let tempDir: string | undefined;
	try {
		const scriptBytes = await fetchOfficialInstaller(target.script);
		tempDir = mkdtempSync(join(tmpdir(), "pidesk-grok-"));
		const scriptPath = join(tempDir, target.script);
		writeFileSync(scriptPath, scriptBytes, { mode: 0o600 });

		const child = exec(target.runner, target.args(scriptPath), {
			cwd: home,
			env: process.env,
			timeout: INSTALL_TIMEOUT_MS,
			windowsHide: true,
			maxBuffer: 4 * 1024 * 1024,
		});
		child.child.stdin?.end();
		await child;
		return undefined;
	} catch (error) {
		return classifyError(error);
	} finally {
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
	}
}
