/**
 * Locates a usable pi CLI entry point and a Node-compatible executable to run it.
 *
 * The CLI is always spawned in RPC mode, so the desktop app only speaks JSONL.
 * Resolution order (first hit wins):
 *   1. PIDESK_CLI / explicit setting
 *   2. a CLI bundled next to the packaged app (resources/pi-cli/cli.js)
 *   3. node_modules/@earendil-works/pi-coding-agent in or above the workspace
 *   4. a `pi` executable on PATH (direct install, symlink, or managed launcher)
 *   5. the managed install root (~/.pi/agent/install/releases/<newest>)
 */
import { execFile } from "node:child_process";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { PI_CLI_MISSING_MESSAGE, PI_PACKAGE_NAME } from "@shared/domain/runtime";
import type { PiRuntimeInfo } from "@shared/protocol/types";

import { isFile } from "../../platform/fs";
import { piNodeTooOld } from "./node-version";

const execFileAsync = promisify(execFile);

const PACKAGE_DIR_NAME = join("@earendil-works", "pi-coding-agent");
const CLI_CANDIDATES = ["dist/cli.js", "dist/bundle/cli.js"];
const isWindows = process.platform === "win32";

function cliFromPackageDir(packageDir: string): string | undefined {
	for (const candidate of CLI_CANDIDATES) {
		const full = join(packageDir, candidate);
		if (isFile(full)) return full;
	}
	return undefined;
}

/** Newest version directory under a managed pi install. */
function newestManagedRelease(installRoot: string): string | undefined {
	try {
		return readdirSync(join(installRoot, "releases"), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
			.at(-1);
	} catch {
		return undefined;
	}
}

function resolveFromNodeModules(startDir: string): string | undefined {
	let current = resolve(startDir);
	for (;;) {
		const cli = cliFromPackageDir(join(current, "node_modules", PACKAGE_DIR_NAME));
		if (cli) return cli;
		const parent = dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
}

function pathSearchDirs(): string[] {
	const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
	if (isWindows) {
		dirs.push(join(homedir(), ".local", "bin"));
		return dirs;
	}
	// Desktop launchers on Linux/macOS often omit user-local bin dirs that interactive shells add.
	const home = homedir();
	const extras = [
		join(home, ".pi", "agent", "bin"),
		join(home, ".local", "bin"),
		join(home, ".volta", "bin"),
		join(home, ".fnm", "current", "bin"),
	];
	for (const extra of extras) {
		if (!dirs.includes(extra)) dirs.push(extra);
	}
	return dirs;
}

function resolveFromPath(): string | undefined {
	const extensions = isWindows ? ["", ".cmd", ".exe", ".bat"] : [""];
	for (const dir of pathSearchDirs()) {
		for (const extension of extensions) {
			const bin = join(dir, `pi${extension}`);
			if (!isFile(bin)) continue;

			let target: string;
			try {
				target = realpathSync(bin);
			} catch {
				continue;
			}

			// node_modules/.bin/pi → node_modules/@earendil-works/pi-coding-agent
			// Also check `<binDir>/node_modules/...` (Windows global `npm i -g` puts `pi.cmd` next to `node_modules`)
			// and `<binDir>/../lib/node_modules/...` (Unix prefix installs).
			const packageDir = [
				join(dirname(target), "..", PACKAGE_DIR_NAME),
				join(dirname(target), "node_modules", PACKAGE_DIR_NAME),
				join(dirname(target), "..", "lib", "node_modules", PACKAGE_DIR_NAME),
			]
				.map(cliFromPackageDir)
				.find(Boolean);
			if (packageDir) return packageDir;

			// A `pi` entry that resolves to a JS file is the CLI itself.
			if (target.toLowerCase().endsWith(".js")) return target;

			// Managed launcher shell script: read the active version and resolve it.
			let script: string;
			try {
				script = readFileSync(target, "utf8");
			} catch {
				continue;
			}
			if (script.includes("install/current-version")) {
				const agentDir = dirname(dir);
				const versionFile = join(agentDir, "install", "current-version");
				if (!isFile(versionFile)) continue;
				const version = readFileSync(versionFile, "utf8").trim();
				const cli = cliFromPackageDir(join(agentDir, "install", "releases", version, "node_modules", PACKAGE_DIR_NAME));
				if (cli) return cli;
			}
		}
	}
	return undefined;
}

function resolveFromManagedRoot(): string | undefined {
	const roots = [process.env.PI_MANAGED_INSTALL_ROOT, join(homedir(), ".pi", "agent", "install")].filter(
		(value): value is string => Boolean(value),
	);
	for (const root of roots) {
		const version = newestManagedRelease(root);
		if (!version) continue;
		const cli = cliFromPackageDir(join(root, "releases", version, "node_modules", PACKAGE_DIR_NAME));
		if (cli) return cli;
	}
	return undefined;
}

function resolveBundled(): string | undefined {
	const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
	const candidates = [
		process.env.PIDESK_BUNDLED_CLI,
		resourcesPath ? join(resourcesPath, "pi-cli", "cli.js") : undefined,
	];
	for (const candidate of candidates) {
		if (candidate && isFile(candidate)) return candidate;
	}
	return undefined;
}

/** Node executable used to run pi CLI helpers and child processes. */
function resolveNodePath(): string {
	return process.env.PIDESK_NODE || process.execPath;
}

async function readPiVersion(cliPath: string, nodePath: string): Promise<string | undefined> {
	try {
		const { stdout } = await execFileAsync(nodePath, [cliPath, "--version"], {
			timeout: 20_000,
		});
		return stdout.trim().split(/\s+/).pop() || undefined;
	} catch {
		return undefined;
	}
}

/**
 * Versions already probed, keyed by CLI and Node path.
 *
 * `--version` boots the whole CLI and takes about half a second, which used to be
 * paid again every time the user opened a different workspace: the resolution is
 * cached per folder, and each new folder missed. The version of a given CLI file
 * does not depend on the folder it is run in, so one probe per path is enough.
 */
const versionCache = new Map<string, Promise<string | undefined>>();

function piVersion(cliPath: string, nodePath: string): Promise<string | undefined> {
	const key = `${cliPath}\u0000${nodePath}`;
	let probed = versionCache.get(key);
	if (!probed) {
		probed = readPiVersion(cliPath, nodePath);
		versionCache.set(key, probed);
	}
	return probed;
}

/**
 * Forgets probed versions. `pi update` can replace the file a stable path points
 * at (a global install), so what that path reports has to be read again.
 */
export function forgetPiVersions(): void {
	versionCache.clear();
}

/** A cold launch must not run even `pi --version`. A standalone custom
 * launcher may have no package metadata; that is not a missing runtime. */
function piManifest(cliPath: string): { version?: string; engine?: unknown } | undefined {
	try {
		const cli = realpathSync(cliPath);
		for (const candidate of CLI_CANDIDATES) {
			const suffix = join(sep, candidate);
			if (!cli.endsWith(suffix)) continue;
			const root = cli.slice(0, -suffix.length);
			const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
			if (pkg.name === PI_PACKAGE_NAME)
				return { version: typeof pkg.version === "string" ? pkg.version : undefined, engine: pkg.engines?.node };
		}
	} catch {
		// A missing or unreadable manifest should never start a CLI as a fallback.
	}
	return undefined;
}

export async function resolvePiRuntime(
	cwd: string,
	overridePath?: string,
	versionSource: "probe" | "manifest" = "probe",
): Promise<PiRuntimeInfo> {
	const nodePath = resolveNodePath();

	let cliPath: string | undefined;
	let source: PiRuntimeInfo["source"] = "node_modules";

	const explicit = overridePath || process.env.PIDESK_CLI;
	if (explicit) {
		const resolved = resolve(explicit);
		if (!isFile(resolved)) throw new Error(`Configured pi CLI path does not exist: ${resolved}`);
		cliPath = resolved;
		source = "setting";
	} else {
		const bundled = resolveBundled();
		if (bundled) {
			cliPath = bundled;
			source = "bundled";
		}
		if (!cliPath) {
			cliPath = resolveFromNodeModules(cwd) ?? resolveFromNodeModules(process.cwd());
		}
		if (!cliPath) {
			cliPath = resolveFromPath();
			if (cliPath) source = "path";
		}
		if (!cliPath) {
			cliPath = resolveFromManagedRoot();
			if (cliPath) source = "managed";
		}
	}

	if (!cliPath) {
		throw new Error(PI_CLI_MISSING_MESSAGE);
	}

	const manifest = piManifest(cliPath);
	if (await piNodeTooOld(manifest?.engine)) {
		return { cliPath, source, nodePath, version: manifest?.version, nodeTooOld: true };
	}
	const version = versionSource === "manifest" ? manifest?.version : await piVersion(cliPath, nodePath);
	return { cliPath, source, nodePath, version };
}
