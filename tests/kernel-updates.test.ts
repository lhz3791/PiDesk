import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { grokInstallerTarget } from "../src/main/features/updates/grok-install";

import { planInstallation, userNpm } from "../src/main/features/updates/kernel-install";
import {
	addKernel,
	verifyAddition,
	checkKernels,
	installKernel,
	verifyKernel,
} from "../src/main/features/updates/kernel-updates";
import { resolvePiRuntime } from "../src/main/features/runtime";
import { PI_PACKAGE_NAME } from "../src/shared/domain/runtime";

vi.mock("../src/main/features/runtime", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/main/features/runtime")>()),
	resolvePiRuntime: vi.fn(),
}));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.resetAllMocks();
});

const base = {
	platform: "linux" as const,
	home: "/home/test",
	codexHome: "/home/test/.codex",
	piRoot: "/home/test/.pi/agent/install",
	node: "/node/bin/node",
	daemon: false,
	id: "opencode" as const,
	path: "/node/bin/opencode",
	real: "/node/lib/node_modules/@opencode/cli/bin/opencode.exe",
	npm: { root: "/node/lib/node_modules", cli: "/node/lib/node_modules/npm/bin/npm-cli.js" },
};

describe("CLI update plans", () => {
	it.each(["linux", "darwin", "win32"] as const)(
		"keeps first installations and updates in the user prefix on %s",
		(platform) => {
			const win = platform === "win32";
			const home = win ? "C:/Users/A B" : "/home/A B";
			const local = userNpm(home, platform);
			const norm = (s: string) => s.replaceAll("\\", "/");
			expect(norm(local.bin)).toBe(home + "/.local/bin");
			expect(norm(local.prefix)).toBe(home + (win ? "/.local/bin" : "/.local"));
			expect(norm(local.root)).toBe(home + (win ? "/.local/bin/node_modules" : "/.local/lib/node_modules"));
			const path = local.bin + (win ? "\\opencode.cmd" : "/opencode");
			const plan = planInstallation({
				...base,
				platform,
				home,
				path,
				real: win ? path : local.root + "/@opencode/cli/bin/opencode.exe",
				npm: { ...base.npm, ...local },
			});
			expect(norm(plan.installDir!)).toBe(norm(local.root) + "/@opencode/cli");
			expect(plan.args).toEqual([base.npm.cli, "install", "--global", "--prefix", local.prefix, "@opencode/cli"]);
		},
	);
	it("refuses to replace an existing binary or configured Pi and verifies actual discovery", async () => {
		const inputs = { cwd: "/", codex: { path: "/existing/codex" }, opencode: {} };
		expect(await addKernel(inputs, "codex")).toEqual({ reason: "conflict" });
		vi.stubEnv("PIDESK_CLI", "/custom/pi");
		vi.mocked(resolvePiRuntime).mockRejectedValue(new Error("invalid override"));
		expect(await addKernel(inputs, "pi")).toEqual({ reason: "conflict" });
		expect(await verifyAddition(inputs, "opencode")).toEqual({ reason: "verify" });
	});
	it("matches the global npm package and skips local, linked, custom and bundled installs", () => {
		expect(planInstallation(base)).toMatchObject({
			file: base.node,
			args: [base.npm.cli, "install", "--global", "@opencode/cli"],
		});
		for (const real of [
			"/project/node_modules/@opencode/cli/bin/opencode.exe",
			"/usr/share/opencode/opencode-cli",
			"/node/lib/node_modules/@opencode/cli-other/cli.js",
		]) {
			expect(planInstallation({ ...base, real })).toEqual({ method: "external", automatic: false });
		}
		for (const source of ["setting", "bundled", "node_modules"] as const) {
			expect(
				planInstallation({ ...base, id: "pi", source, real: base.npm.root + "/" + PI_PACKAGE_NAME + "/dist/cli.js" })
					.method,
			).toBe("external");
		}
	});
	it("uses Windows npm through Node and never runs the cmd shim as a shell", () => {
		const windows = {
			...base,
			platform: "win32" as const,
			path: "C:\\Users\\A B\\npm\\codex.cmd",
			id: "codex" as const,
			node: "C:\\Program Files\\nodejs\\node.exe",
			npm: {
				root: "C:\\Users\\A B\\npm\\node_modules",
				cli: "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js",
			},
		};
		expect(planInstallation({ ...windows, real: windows.path })).toMatchObject({
			file: windows.node,
			args: [windows.npm.cli, "install", "--global", "@openai/codex"],
		});
		expect(planInstallation({ ...windows, real: "D:\\other\\codex.cmd", path: "D:\\other\\codex.cmd" }).method).toBe(
			"external",
		);
	});
	it("distinguishes brew formulae, casks and the standalone installer", () => {
		expect(
			planInstallation({ ...base, platform: "darwin", real: "/opt/homebrew/Cellar/opencode/2.0/bin/opencode" }),
		).toMatchObject({ file: "/opt/homebrew/bin/brew", args: ["upgrade", "--formula", "opencode"] });
		expect(
			planInstallation({ ...base, platform: "darwin", id: "codex", real: "/usr/local/Caskroom/codex/0.1/codex" }),
		).toMatchObject({ file: "/usr/local/bin/brew", args: ["upgrade", "--cask", "codex"] });
		expect(planInstallation({ ...base, real: base.home + "/.opencode/bin/opencode" }).args).toEqual([
			"upgrade",
			"--method",
			"curl",
		]);
		const codex = {
			...base,
			id: "codex" as const,
			path: "/home/test/.local/bin/codex",
			real: base.codexHome + "/packages/standalone/releases/version/bin/codex",
		};
		expect(planInstallation(codex)).toMatchObject({
			installDir: base.codexHome + "/packages/standalone",
			file: codex.path,
			args: ["update"],
			automatic: true,
		});
		expect(planInstallation({ ...codex, daemon: true }).automatic).toBe(false);
		const grok = {
			...base,
			id: "grok" as const,
			grokHome: "/home/test/.grok",
			path: "/home/test/.local/bin/grok",
			real: "/home/test/.grok/downloads/agent-host-2.0.31-linux-x86_64",
		};
		expect(planInstallation(grok)).toMatchObject({
			method: "grok",
			installDir: "/home/test/.grok",
			file: grok.path,
			args: ["update"],
			automatic: true,
		});
		expect(planInstallation({ ...grok, real: "/usr/local/bin/grok" })).toEqual({
			method: "external",
			automatic: false,
		});
	});
});

describe("kernel update helper", () => {
	it("diagnoses installed Pi before retrying npm or probing a broken CLI", async () => {
		vi.mocked(resolvePiRuntime).mockResolvedValue({
			cliPath: "/pi/dist/cli.js",
			version: "1.2.3",
			source: "path",
			nodePath: "/node",
			nodeTooOld: true,
		});
		const inputs = { cwd: "/", opencode: {}, codex: {} };
		expect(await addKernel(inputs, "pi")).toEqual({ reason: "node" });
		expect(await verifyAddition(inputs, "pi")).toEqual({ reason: "node" });
		expect(vi.mocked(resolvePiRuntime).mock.calls.map((call) => call[2])).toEqual(["manifest", "manifest"]);
	});

	it("isolates network errors, handles semver and never fetches for missing kernels", async () => {
		vi.mocked(resolvePiRuntime).mockRejectedValue(new Error("missing"));
		const fetch = vi.fn(async (url: string) => {
			if (url.includes("@opencode")) throw new Error("offline");
			return Response.json({ version: "0.100.0" });
		});
		vi.stubGlobal("fetch", fetch);
		const rows = await checkKernels({
			cwd: "/",
			opencode: { path: "/usr/bin/absent-cli", version: "opencode v2.6.7" },
			codex: { path: "/usr/bin/absent-codex", version: "codex-cli 0.99.1" },
		});
		expect(rows).toMatchObject([
			{ status: "missing" },
			{ current: "2.6.7", status: "failed" },
			{ current: "0.99.1", latest: "0.100.0", status: "available" },
			{ id: "grok", status: "missing" },
		]);
		expect(fetch).toHaveBeenCalledTimes(2);
	});
	it("selects the official Grok installer script and runner per platform", () => {
		const linux = grokInstallerTarget("linux")!;
		expect(linux.script).toBe("install.sh");
		expect(linux.runner).toBe("bash");
		expect(linux.args("/tmp/install.sh")).toEqual(["/tmp/install.sh"]);

		const macos = grokInstallerTarget("darwin")!;
		expect(macos.script).toBe("install.sh");
		expect(macos.runner).toBe("bash");
		expect(macos.args("/tmp/install.sh")).toEqual(["/tmp/install.sh"]);

		const win = grokInstallerTarget("win32")!;
		expect(win.script).toBe("install.ps1");
		expect(win.runner).toBe("powershell.exe");
		expect(win.args("C:\\tmp\\install.ps1")).toEqual([
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			"C:\\tmp\\install.ps1",
		]);

		expect(grokInstallerTarget("freebsd")).toBeUndefined();
	});
	it("runs the official Grok installer with fallback mirror, verifies discovery, maps errors, and rejects conflicts", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "grok-add-")));
		const grokHome = join(root, ".grok");
		const inputs = { cwd: root, opencode: {}, codex: {}, grok: {} };
		try {
			vi.stubEnv("HOME", root);
			vi.stubEnv("GROK_HOME", grokHome);
			vi.stubEnv("GROK_CONFIG_PATH", join(grokHome, "config.toml"));

			// Both official script endpoints fail -> network error.
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => new Response("down", { status: 503 })),
			);
			expect(await addKernel(inputs, "grok")).toEqual({ reason: "network" });

			// Script exits with binary download failure -> network error.
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => new Response('#!/bin/sh\necho "Error: binary download failed" >&2\nexit 1\n')),
			);
			expect(await addKernel(inputs, "grok")).toEqual({ reason: "network" });

			// Script exits with broken binary failure -> verify error.
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => new Response('#!/bin/sh\necho "Error: downloaded grok failed to run" >&2\nexit 1\n')),
			);
			expect(await addKernel(inputs, "grok")).toEqual({ reason: "verify" });

			// Primary fails (502) -> fallback serves fixture official install script.
			const fixtureInstaller = `#!/bin/sh
set -e
mkdir -p "$HOME/.grok/downloads" "$HOME/.grok/bin"
cat > "$HOME/.grok/downloads/grok-test" <<'EOF'
#!/bin/sh
echo "grok 2.1.0"
EOF
chmod +x "$HOME/.grok/downloads/grok-test"
ln -sf "../downloads/grok-test" "$HOME/.grok/bin/grok"
`;
			const fetchMock = vi.fn(async (url: string) => {
				if (url === "https://x.ai/cli/install.sh") return new Response("fail", { status: 502 });
				if (url === "https://storage.googleapis.com/grok-build-public-artifacts/cli/install.sh") {
					return new Response(fixtureInstaller);
				}
				return new Response("not found", { status: 404 });
			});
			vi.stubGlobal("fetch", fetchMock);
			expect(await addKernel(inputs, "grok")).toEqual({});

			const binPath = join(grokHome, "bin", "grok");
			expect(lstatSync(binPath).isSymbolicLink()).toBe(true);
			expect(readlinkSync(binPath)).toBe("../downloads/grok-test");

			const verified = await verifyAddition({ ...inputs, grok: { path: binPath, version: "grok 2.1.0" } }, "grok");
			expect(verified.kernel).toMatchObject({
				id: "grok",
				method: "grok",
				current: "2.1.0",
				latest: "2.1.0",
				status: "current",
				automatic: true,
			});

			// External Grok binary does not pass verifyAddition.
			expect(await verifyAddition({ ...inputs, grok: { path: "/bin/sh", version: "grok 2.1.0" } }, "grok")).toEqual({
				reason: "verify",
			});

			// Existing binary returns conflict without fetching.
			fetchMock.mockClear();
			expect(await addKernel(inputs, "grok")).toEqual({ reason: "conflict" });
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	it("checks, updates, and verifies a fixture Grok installation under GROK_HOME", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "grok-update-")));
		try {
			const grokHome = join(root, "grok");
			const binDir = join(grokHome, "bin");
			const dlDir = join(grokHome, "downloads");
			mkdirSync(binDir, { recursive: true });
			mkdirSync(dlDir, { recursive: true });
			const versionFile = join(grokHome, "current-version");
			const calledFile = join(grokHome, "called");
			writeFileSync(versionFile, "2.0.30");
			const realBin = join(dlDir, "agent-host-2.0.30-test");
			writeFileSync(
				realBin,
				`#!/bin/sh
if [ "$1" = "--version" ]; then echo "grok $(cat "${versionFile}")"; exit 0; fi
if [ "$1" = "update" ] && [ "$2" = "--check" ]; then echo '{"currentVersion":"2.0.30","latestVersion":"2.0.31","updateAvailable":true}'; exit 0; fi
if [ "$1" = "update" ]; then printf "%s|%s" "$GROK_HOME" "$*" > "${calledFile}"; echo "2.0.31" > "${versionFile}"; exit 0; fi
exit 1
`,
			);
			chmodSync(realBin, 0o755);
			const cliPath = join(binDir, "grok");
			symlinkSync(realBin, cliPath);
			vi.stubEnv("GROK_HOME", grokHome);
			vi.stubEnv("GROK_CONFIG_PATH", join(grokHome, "config.toml"));
			vi.mocked(resolvePiRuntime).mockRejectedValue(new Error("missing"));

			const inputs = { cwd: root, opencode: {}, codex: {}, grok: { path: cliPath, version: "grok 2.0.30" } };
			const row = (await checkKernels(inputs)).find((r) => r.id === "grok")!;
			expect(row).toMatchObject({
				id: "grok",
				method: "grok",
				current: "2.0.30",
				latest: "2.0.31",
				status: "available",
				automatic: true,
				configDir: grokHome,
				path: cliPath,
			});

			await expect(installKernel(inputs, { ...row, path: "/other/grok" }, false)).rejects.toThrow("changed");
			await expect(installKernel(inputs, { ...row, latest: "2.0.29" }, true)).rejects.toThrow("changed");
			await expect(verifyKernel(inputs, row)).rejects.toThrow("did not advance");

			await installKernel(inputs, row, true);
			expect(readFileSync(calledFile, "utf8")).toBe(`${grokHome}|update`);

			const updatedInputs = { ...inputs, grok: { path: cliPath, version: "grok 2.0.31" } };
			expect((await verifyKernel(updatedInputs, row)).kernel).toMatchObject({
				current: "2.0.31",
				latest: "2.0.31",
				status: "current",
			});

			// Fallback to currentVersion when updateAvailable is false and latestVersion is omitted.
			writeFileSync(
				realBin,
				`#!/bin/sh
if [ "$1" = "update" ] && [ "$2" = "--check" ]; then echo '{"currentVersion":"2.0.31","updateAvailable":false}'; exit 0; fi
exit 1
`,
			);
			chmodSync(realBin, 0o755);
			const upToDate = (await checkKernels(updatedInputs)).find((r) => r.id === "grok")!;
			expect(upToDate).toMatchObject({ current: "2.0.31", latest: "2.0.31", status: "current" });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	it("updates a fixture managed Pi, rechecks eligibility and verifies the new version independently", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "kernel test ")));
		try {
			const dir = join(root, "releases", "1.0.0", "node_modules", PI_PACKAGE_NAME, "dist");
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(root, "current-version"), "1.0.0");
			const cliPath = join(dir, "cli.js");
			writeFileSync(
				cliPath,
				'require("node:fs").writeFileSync(require("node:path").join(process.env.PI_MANAGED_INSTALL_ROOT,"called"),JSON.stringify(process.argv.slice(2)))',
			);
			vi.stubEnv("PI_MANAGED_INSTALL_ROOT", root);
			vi.stubEnv("PI_CODING_AGENT_DIR", join(root, "agent"));
			vi.stubEnv("PI_OFFLINE", "");
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => Response.json({ version: "1.0.1" })),
			);
			const runtime = { source: "managed" as const, cliPath, nodePath: process.execPath, version: "1.0.0" };
			vi.mocked(resolvePiRuntime).mockResolvedValue(runtime);
			const inputs = { cwd: root, opencode: {}, codex: {} };
			const row = (await checkKernels(inputs))[0]!;
			expect(row).toMatchObject({
				method: "pi",
				status: "available",
				automatic: true,
				configDir: join(root, "agent"),
				path: cliPath,
			});
			await expect(installKernel(inputs, { ...row, path: "other" }, false)).rejects.toThrow("changed");
			await expect(installKernel(inputs, { ...row, latest: "0.9.0" }, true)).rejects.toThrow("changed");
			await installKernel(inputs, row, true);
			expect(readFileSync(join(root, "called"), "utf8")).toBe('["update"]');
			await expect(verifyKernel(inputs, row)).rejects.toThrow("did not advance");
			vi.mocked(resolvePiRuntime).mockResolvedValue({ ...runtime, version: "1.0.1" });
			expect((await verifyKernel(inputs, row)).kernel).toMatchObject({ current: "1.0.1", status: "current" });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
