/** pi CLI discovery: manifest reads and once-per-path version probes. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { describe, expect, it } from "vitest";

import { forgetPiVersions, resolvePiRuntime } from "../src/main/features/runtime/runtime";

describe("resolvePiRuntime", () => {
	it.each(["dist", "dist/bundle"])("reads %s metadata without executing pi, even if missing", async (dir) => {
		const root = mkdtempSync(join(tmpdir(), "pidesk-cold-"));
		try {
			mkdirSync(join(root, dir), { recursive: true });
			const marker = join(root, "launched");
			const cli = join(root, dir, "cli.js");
			writeFileSync(cli, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started')`);
			expect((await resolvePiRuntime(root, cli, "manifest")).version).toBeUndefined();
			writeFileSync(
				join(root, "package.json"),
				JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.2.3" }),
			);
			expect((await resolvePiRuntime(root, cli, "manifest")).version).toBe("1.2.3");
			expect(existsSync(marker)).toBe(false);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	/**
	 * `--version` boots the whole CLI (~0.5 s). Resolving a second folder used to
	 * probe again, which is where workspace switching spent most of its wait, so
	 * one probe per CLI path is the rule to keep.
	 */
	it("probes the CLI version once per path, however many folders it is used in", async () => {
		const root = mkdtempSync(join(tmpdir(), "pidesk-runtime-"));
		const probes = join(root, "probes.log");
		const cli = join(root, "cli.js");
		writeFileSync(cli, `require("node:fs").appendFileSync(${JSON.stringify(probes)}, "x"); console.log("pi 9.9.9");`);

		const first = await resolvePiRuntime(root, cli);
		const second = await resolvePiRuntime(join(root, "other"), cli);

		expect(first.version).toBe("9.9.9");
		expect(second.version).toBe("9.9.9");
		expect(readFileSync(probes, "utf8")).toHaveLength(1);

		// `pi update` can replace what a stable path points at, so an explicit
		// refresh has to ask again.
		forgetPiVersions();
		await resolvePiRuntime(root, cli);
		expect(readFileSync(probes, "utf8")).toHaveLength(2);
	});

	it("discovers pi installed in a Windows-style global npm prefix on PATH", async () => {
		const root = mkdtempSync(join(tmpdir(), "pidesk-npm-path-"));
		const npmDir = join(root, "npm");
		const pkgDir = join(npmDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist");
		const workDir = join(root, "work");
		const prevPath = process.env.PATH;
		const prevCli = process.env.PIDESK_CLI;
		try {
			mkdirSync(pkgDir, { recursive: true });
			mkdirSync(workDir, { recursive: true });
			const cli = join(pkgDir, "cli.js");
			writeFileSync(cli, "console.log('pi 2.3.4');");
			writeFileSync(
				join(npmDir, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"),
				JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "2.3.4" }),
			);
			writeFileSync(join(npmDir, "pi"), "#!/bin/sh\n");
			delete process.env.PIDESK_CLI;
			process.env.PATH = `${npmDir}${delimiter}${prevPath ?? ""}`;

			const runtime = await resolvePiRuntime(workDir, undefined, "manifest");
			expect(runtime.source).toBe("path");
			expect(runtime.cliPath).toBe(cli);
			expect(runtime.version).toBe("2.3.4");
		} finally {
			process.env.PATH = prevPath;
			if (prevCli !== undefined) process.env.PIDESK_CLI = prevCli;
			rmSync(root, { recursive: true, force: true });
		}
	});
});
