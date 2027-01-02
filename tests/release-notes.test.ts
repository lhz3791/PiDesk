import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	extractChangelogSection,
	readReleaseNotesFromChangelog,
	resolveReleaseNotes,
	validateReleaseNotes,
} from "../scripts/release-notes.mjs";

const RELEASE_NOTES_SCRIPT = resolve(process.cwd(), "scripts/release-notes.mjs");
const TAURI_CONF_PATH = resolve(process.cwd(), "src-tauri/tauri.conf.json");

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pidesk-release-notes-test-"));
	tempDirs.push(dir);
	return dir;
}

describe("release-notes", () => {
	it("extracts Keep a Changelog, v-prefixed, and plain version sections while preserving ### subsections", () => {
		const changelog = [
			"# Changelog",
			"",
			"## [0.5.11] - 2027-01-01",
			"",
			"### 新增与优化",
			"- 支持统一内核预热池",
			"",
			"### 修复",
			"- 修复会话清理顺序问题",
			"",
			"## v0.5.10 - 2027-01-01",
			"- 内核登录引导",
			"",
			"## 0.5.9",
			"- 原生 Files 与 Git",
		].join("\n");

		expect(extractChangelogSection(changelog, "0.5.11")).toBe(
			["### 新增与优化", "- 支持统一内核预热池", "", "### 修复", "- 修复会话清理顺序问题"].join("\n"),
		);
		expect(extractChangelogSection(changelog, "v0.5.10")).toBe("- 内核登录引导");
		expect(extractChangelogSection(changelog, "0.5.9")).toBe("- 原生 Files 与 Git");
	});

	it("rejects missing, duplicate, empty, heading-only, and placeholder sections", () => {
		expect(() => extractChangelogSection("## [0.5.10]\n- note", "0.5.11")).toThrow(/Missing release notes/);
		expect(() => extractChangelogSection("## [0.5.11]\n- one\n## [0.5.11]\n- two", "0.5.11")).toThrow(
			/Duplicate release notes/,
		);
		expect(() => extractChangelogSection("## [0.5.11]\n\n## [0.5.10]\n- old", "0.5.11")).toThrow(/cannot be empty/);
		expect(() => extractChangelogSection("## [0.5.11]\n### Added\n---\n", "0.5.11")).toThrow(/substantive content/);

		for (const placeholder of ["TBD", "TODO", "WIP", "N/A", "none", "PiDesk v0.5.11", "0.5.11"]) {
			expect(() => validateReleaseNotes(placeholder, "0.5.11")).toThrow(/placeholder/);
		}
	});

	it("honors override precedence (--notes-file > --notes > CHANGELOG.md) and rejects empty overrides", () => {
		const dir = makeTempDir();
		const changelogPath = join(dir, "CHANGELOG.md");
		const notesFilePath = join(dir, "notes.md");
		writeFileSync(changelogPath, "## [0.5.11]\n- From changelog\n");
		writeFileSync(notesFilePath, "- From notes file\n");

		expect(resolveReleaseNotes({ version: "0.5.11", changelogPath })).toBe("- From changelog");
		expect(resolveReleaseNotes({ version: "0.5.11", notesArg: "- From flag", changelogPath })).toBe("- From flag");
		expect(
			resolveReleaseNotes({
				version: "0.5.11",
				notesArg: "- From flag",
				notesFileArg: notesFilePath,
				changelogPath,
			}),
		).toBe("- From notes file");
		expect(() => resolveReleaseNotes({ version: "0.5.11", notesArg: "", changelogPath })).toThrow(/cannot be empty/);
		expect(() => resolveReleaseNotes({ version: "0.5.11", notesArg: "   ", changelogPath })).toThrow(/cannot be empty/);
	});

	it("validates notes via CLI --check and fails cleanly when missing", () => {
		const dir = makeTempDir();
		const changelogPath = join(dir, "CHANGELOG.md");
		writeFileSync(changelogPath, "## [1.2.3]\n- Added feature X\n");

		const out = execFileSync("node", [RELEASE_NOTES_SCRIPT, "1.2.3", "--changelog", changelogPath, "--check"], {
			encoding: "utf8",
		});
		expect(out).toContain("Validated release notes for v1.2.3");

		expect(() =>
			execFileSync("node", [RELEASE_NOTES_SCRIPT, "1.2.4", "--changelog", changelogPath, "--check"], {
				stdio: "pipe",
			}),
		).toThrow();
	});

	it("ensures repository CHANGELOG.md has valid release notes for the current app version", () => {
		const conf = JSON.parse(readFileSync(TAURI_CONF_PATH, "utf8")) as { version: string };
		const notes = readReleaseNotesFromChangelog(conf.version);
		expect(notes.length).toBeGreaterThan(0);
	});
});
