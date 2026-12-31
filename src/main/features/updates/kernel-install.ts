import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { promisify } from "node:util";

import { PI_PACKAGE_NAME } from "@shared/domain/runtime";
import type { KernelAddProblem, KernelId, KernelUpdate, PiRuntimeInfo } from "@shared/protocol/types";
import { isFile } from "../../platform/fs";
import { grokHomeDir } from "../../platform/grok-config";
import { nodeTooOld, piNodeTooOld } from "../runtime";
import { addGrokCli } from "./grok-install";

const exec = promisify(execFile);
const packages: Partial<Record<KernelId, string>> = {
	pi: PI_PACKAGE_NAME,
	codex: "@openai/codex",
	opencode: "@opencode/cli",
};

interface Plan {
	method: KernelUpdate["method"];
	automatic: boolean;
	file?: string;
	args?: string[];
	installDir?: string;
}
const external: Plan = { method: "external", automatic: false };

interface Installation {
	id: KernelId;
	path: string;
	real: string;
	platform: NodeJS.Platform;
	home: string;
	codexHome: string;
	grokHome?: string;
	piRoot: string;
	piVersion?: string;
	source?: PiRuntimeInfo["source"];
	node: string;
	npm?: { cli: string; root: string; prefix?: string };
	daemon: boolean;
}

/** Only update the installation that won discovery. Never run a workspace launcher to upgrade itself. */
export function planInstallation(input: Installation): Plan {
	const { id, path, real, platform, home, codexHome, piRoot, piVersion, source, node, npm } = input;
	const windows = platform === "win32";
	const p = windows ? win32 : posix;
	const within = (dir: string) => {
		const rel = p.relative(dir, real);
		return rel !== "" && !rel.startsWith("..") && !p.isAbsolute(rel);
	};
	if (id === "pi") {
		if (source !== "path" && source !== "managed") return external;
		if (
			piVersion &&
			/^[\w.+-]+$/.test(piVersion) &&
			within(p.join(piRoot, "releases", piVersion, "node_modules", PI_PACKAGE_NAME))
		) {
			return { method: "pi", automatic: true, file: node, args: [real, "update"], installDir: piRoot };
		}
	}
	if (
		id === "codex" &&
		within(p.join(codexHome, "packages", "standalone", "releases")) &&
		p.basename(real) === (windows ? "codex.exe" : "codex")
	) {
		// The standalone updater may also restart a separately managed background server.
		return {
			method: "codex",
			installDir: p.join(codexHome, "packages", "standalone"),
			automatic: !input.daemon,
			file: path,
			args: ["update"],
		};
	}
	if (id === "opencode") {
		if (!windows && real === p.join(home, ".opencode", "bin", "opencode"))
			return {
				method: "opencode",
				installDir: p.join(home, ".opencode"),
				automatic: true,
				file: real,
				args: ["upgrade", "--method", "curl"],
			};
	}
	if (id === "grok") {
		const grokHome = input.grokHome || p.join(home, ".grok");
		if (within(grokHome)) {
			return {
				method: "grok",
				installDir: grokHome,
				automatic: true,
				file: path,
				args: ["update"],
			};
		}
		return external;
	}
	if (platform === "darwin") {
		for (const prefix of ["/opt/homebrew", "/usr/local"]) {
			const brew = p.join(prefix, "bin", "brew");
			if (id === "codex" && within(p.join(prefix, "Caskroom", "codex")))
				return {
					method: "brew",
					installDir: p.join(prefix, "Caskroom", "codex"),
					automatic: true,
					file: brew,
					args: ["upgrade", "--cask", "codex"],
				};
			if (id === "opencode" && within(p.join(prefix, "Cellar", "opencode")))
				return {
					method: "brew",
					installDir: p.join(prefix, "Cellar", "opencode"),
					automatic: true,
					file: brew,
					args: ["upgrade", "--formula", "opencode"],
				};
		}
	}
	if (npm) {
		const pkg = packages[id];
		if (!pkg) return external;
		// npm on Windows exposes .cmd shims. Run npm-cli.js with Node, never cmd.exe.
		const shim = windows && id !== "pi" && p.relative(p.join(p.dirname(npm.root), id + ".cmd"), path) === "";
		if (within(p.join(npm.root, pkg)) || shim)
			return {
				method: "npm",
				installDir: p.join(npm.root, pkg),
				automatic: true,
				file: node,
				args: [npm.cli, "install", "--global", ...(npm.prefix ? ["--prefix", npm.prefix] : []), pkg],
			};
	}
	return external;
}

// npm puts Windows shims directly under the prefix. Both platforms end up in
// the same per-user bin directory already searched by the native CLI probes.
export function userNpm(home: string, platform: NodeJS.Platform) {
	const windows = platform === "win32";
	const p = windows ? win32 : posix;
	const bin = p.join(home, ".local", "bin");
	const prefix = windows ? bin : p.dirname(bin);
	const root = windows ? p.join(prefix, "node_modules") : p.join(prefix, "lib", "node_modules");
	return { bin, prefix, root };
}

function npmCli() {
	const bin = dirname(process.execPath);
	const candidates =
		process.platform === "win32"
			? [join(bin, "node_modules/npm/bin/npm-cli.js")]
			: [
					join(bin, "../lib/node_modules/npm/bin/npm-cli.js"),
					join(bin, "../share/nodejs/npm/bin/npm-cli.js"),
					join(bin, "npm"),
				];
	for (const path of candidates) {
		if (!isFile(path)) continue;
		const resolved = realpathSync(path);
		if (resolved.endsWith("npm-cli.js")) return resolved;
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

/** A new CLI is installed only on explicit request. Nothing supplied by a project
 * or the WebView is interpolated into the package, destination or npm command. */
export async function addUserCli(id: KernelId): Promise<KernelAddProblem | undefined> {
	if (id === "grok") return addGrokCli();
	const pkg = packages[id];
	if (!pkg) return "failed";
	const { prefix, root, bin } = userNpm(homedir(), process.platform);
	try {
		if (id === "pi" && (nodeTooOld(process.versions.node) || (await piNodeTooOld()))) return "node";
		const cli = npmCli();
		if (!cli) return "npm";
		const names = id === "opencode" ? ["opencode", "opencode2"] : [id];
		const suffixes = process.platform === "win32" ? ["", ".cmd", ".ps1", ".exe"] : [""];
		if (occupied(join(root, pkg)) || names.some((name) => suffixes.some((ext) => occupied(join(bin, name + ext)))))
			return "conflict";
		await runInstaller(
			{
				method: "npm",
				automatic: false,
				file: process.execPath,
				args: [
					cli,
					"install",
					"--global",
					"--prefix",
					prefix,
					"--no-audit",
					"--no-fund",
					...(id === "pi" ? ["--engine-strict"] : []),
					pkg,
				],
			},
			"latest",
		);
		return undefined;
	} catch (error) {
		const text = String(error);
		if (id === "pi" && /EBADENGINE/.test(text)) return "node";
		if (/EACCES|EPERM/.test(text)) return "permission";
		if (/ENOSPC|EDQUOT|Unknown system error -122|disk quota exceeded/i.test(text)) return "space";
		if (/EEXIST/.test(text)) return "conflict";
		if (/ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|CERT_|network|E50[0-9]/i.test(text)) return "network";
		return "failed";
	}
}

async function npmInstall(path: string, real: string, id: KernelId) {
	const pkgName = packages[id];
	if (!pkgName || (!real.includes("node_modules") && !path.endsWith(".cmd"))) return;
	const cli = npmCli();
	if (!cli) return;
	try {
		const local = userNpm(homedir(), process.platform);
		const localPkg = join(local.root, pkgName);
		if (
			(real.startsWith(localPkg + (process.platform === "win32" ? "\\" : "/")) ||
				path === join(local.bin, id + ".cmd")) &&
			isFile(join(localPkg, "package.json")) &&
			realpathSync(localPkg) === localPkg
		) {
			return { cli, root: local.root, prefix: local.prefix };
		}
		const { stdout } = await exec(process.execPath, [cli, "root", "--global"], {
			cwd: homedir(),
			timeout: 5000,
			windowsHide: true,
		});
		const root = realpathSync(stdout.trim());
		const pkg = join(root, pkgName);
		if (realpathSync(pkg) !== pkg || !isFile(join(pkg, "package.json"))) return;
		accessSync(root, constants.W_OK);
		return { cli, root };
	} catch {
		return;
	}
}

export async function detectPlan(id: KernelId, path: string, runtime?: PiRuntimeInfo): Promise<Plan> {
	try {
		const home = homedir();
		const real = realpathSync(path);
		const piRoot = process.env.PI_MANAGED_INSTALL_ROOT || join(home, ".pi/agent/install");
		const codexHome = process.env.CODEX_HOME || join(home, ".codex");
		const grokHome = grokHomeDir();
		const current = join(piRoot, "current-version");
		const piVersion = id === "pi" && isFile(current) ? readFileSync(current, "utf8").trim() : undefined;
		const input = {
			id,
			path,
			real,
			platform: process.platform,
			home,
			codexHome,
			grokHome,
			piRoot,
			piVersion,
			source: runtime?.source,
			node: runtime?.nodePath ?? process.execPath,
			daemon: isFile(join(codexHome, "app-server-daemon/daemon.pid")),
		};
		const plan = planInstallation(input);
		if (plan.method !== "external" || (runtime && runtime.source !== "path")) return plan;
		return planInstallation({ ...input, npm: await npmInstall(path, real, id) });
	} catch {
		return external;
	}
}

export async function runInstaller(plan: Plan, latest: string) {
	if (!plan.file || !plan.args) throw new Error("Unsupported installation");
	const env = { ...process.env };
	if (plan.method === "pi" && plan.installDir) env.PI_MANAGED_INSTALL_ROOT = plan.installDir;
	if (plan.method === "grok" && plan.installDir) env.GROK_HOME = plan.installDir;
	const args = [...plan.args];
	if (plan.method === "npm") args[args.length - 1] += "@" + latest;
	const child = exec(plan.file, args, {
		cwd: homedir(),
		env,
		timeout: 600_000,
		windowsHide: true,
		maxBuffer: 4 * 1024 * 1024,
	});
	child.child.stdin?.end();
	await child;
}
