import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kernelConfigDir } from "../src/main/platform/kernel-config";

describe("CLI configuration folders", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "kernel config "));
		vi.stubEnv("PI_AGENT_DIR", join(root, "pi"));
		vi.stubEnv("PI_CODING_AGENT_DIR", undefined);
		vi.stubEnv("OPENCODE_CONFIG", undefined);
		vi.stubEnv("XDG_CONFIG_HOME", root);
		vi.stubEnv("CODEX_HOME", join(root, "codex"));
		vi.stubEnv("GROK_HOME", join(root, "grok"));
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});
	it.each(["pi", "opencode", "codex", "grok"] as const)(
		"resolves the %s folder without creating files or directories",
		(id) => {
			const dir = join(root, id);
			expect(kernelConfigDir(id)).toBe(dir);
			expect(existsSync(dir)).toBe(false);
			mkdirSync(dir);
			expect(kernelConfigDir(id)).toBe(dir);
			expect(readdirSync(dir)).toEqual([]);
		},
	);
	it("uses the parent folder for custom profiles without changing existing files", () => {
		const dir = join(root, "custom profile");
		mkdirSync(dir);
		const custom = join(dir, "profile.jsonc");
		vi.stubEnv("OPENCODE_CONFIG", custom);
		vi.stubEnv("PI_CODING_AGENT_DIR", dir);
		writeFileSync(custom, "// keep\n{}\n");
		writeFileSync(join(dir, "models.json"), "{}");
		expect(kernelConfigDir("opencode")).toBe(dir);
		expect(kernelConfigDir("pi")).toBe(dir);
		expect(readdirSync(dir).sort()).toEqual(["models.json", "profile.jsonc"]);
		expect(readFileSync(custom, "utf8")).toBe("// keep\n{}\n");
	});
	it("ignores non-local or relative configuration paths", () => {
		for (const path of ["relative.json", "https://example.com/config", "//server/share/file.json"]) {
			vi.stubEnv("OPENCODE_CONFIG", path);
			expect(kernelConfigDir("opencode")).toBeUndefined();
		}
	});
});
