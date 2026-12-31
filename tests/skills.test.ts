import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteSkill, listSkills, readSkill } from "../src/main/features/skills";
import { SkillContent, SkillsDialog } from "../src/renderer/src/features/settings/components/SkillsDialog";

const source = "---\r\nname: 'notes'\r\ndescription: >-\r\n  Read and\r\n  summarize notes.\r\n---\r\n# Notes";

function install(path: string, content = source) {
	mkdirSync(path, { recursive: true });
	writeFileSync(join(path, "SKILL.md"), content);
	return path;
}

describe("local skills", () => {
	let home: string;
	let cwd: string;
	let user: string;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "pidesk-skills-"));
		cwd = join(home, "project");
		user = join(home, "agent", "skills");
		mkdirSync(cwd);
		vi.stubEnv("HOME", home);
		vi.stubEnv("USERPROFILE", home);
		vi.stubEnv("PI_CODING_AGENT_DIR", "");
		vi.stubEnv("PI_AGENT_DIR", join(home, "agent"));
		vi.stubEnv("CODEX_HOME", join(home, "codex"));
		vi.stubEnv("GROK_HOME", join(home, "grok"));
		vi.stubEnv("OPENCODE_CONFIG", join(home, "oc", "opencode.json"));
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	});

	it("leaves missing folders absent and isolates each kernel profile", () => {
		expect(listSkills("pi", cwd)).toEqual([]);
		expect(existsSync(user)).toBe(false);
		const codex = install(join(home, "codex", "skills", "doc"));
		const oc = install(join(home, "oc", "skills", "doc"));
		const grok = install(join(home, "grok", "skills", "doc"));
		install(join(home, "codex", "skills", ".system", "built-in"));
		expect(listSkills("pi", cwd)).toEqual([]);
		expect(listSkills("codex", cwd).map((row) => row.path)).toEqual([codex]);
		expect(listSkills("opencode", cwd).map((row) => row.path)).toEqual([oc]);
		expect(listSkills("grok", cwd).map((row) => row.path)).toEqual([grok]);
	});

	it("keeps same-name entries distinct and deletes only the selected installation and its assets", () => {
		const local = install(join(user, "collection", "doc"));
		const shared = install(join(home, ".agents", "skills", "doc"));
		const project = install(join(cwd, ".pi", "skills", "doc"));
		writeFileSync(join(project, "script.sh"), "exit 1");
		const rows = listSkills("pi", cwd);
		expect(rows.map((row) => row.scope).sort()).toEqual(["project", "shared", "user"]);
		expect(new Set(rows.map((row) => row.id)).size).toBe(3);
		const row = rows.find((r) => r.path === project)!;
		expect(row).toMatchObject({ name: "notes", description: "Read and summarize notes.", kind: "directory" });
		expect(row).not.toHaveProperty("content");
		expect(readSkill("pi", cwd, row.id)).toEqual({ content: source, truncated: false });
		expect(() => deleteSkill("pi", home, row.id)).toThrow();
		deleteSkill("pi", cwd, row.id);
		expect(existsSync(project)).toBe(false);
		for (const path of [local, shared]) expect(readFileSync(join(path, "SKILL.md"), "utf8")).toBe(source);
		expect(listSkills("pi", cwd)).toHaveLength(2);
	});

	it("recognizes standalone pi skills without exposing other Markdown files for deletion", () => {
		mkdirSync(user, { recursive: true });
		writeFileSync(join(user, "README.md"), "# Docs");
		writeFileSync(join(user, "quick.md"), source);
		const rows = listSkills("pi", cwd);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.kind).toBe("file");
		deleteSkill("pi", cwd, rows[0]!.id);
		expect(existsSync(join(user, "quick.md"))).toBe(false);
		expect(existsSync(join(user, "README.md"))).toBe(true);
	});

	it("refuses paths, stale ids, and a skill replaced between preview and confirmation", () => {
		const path = install(join(user, "old"));
		const id = listSkills("pi", cwd)[0]!.id;
		install(path, "# Replacement");
		for (const value of [id, path, "../old", "a".repeat(64)]) {
			expect(() => readSkill("pi", cwd, value)).toThrow();
			expect(() => deleteSkill("pi", cwd, value)).toThrow();
		}
		expect(readFileSync(join(path, "SKILL.md"), "utf8")).toEqual("# Replacement");
	});

	it.skipIf(process.platform === "win32")(
		"unlinks a user shortcut and ignores redirected project folders and manifests",
		() => {
			const original = install(join(home, "outside", "skills", "source"));
			mkdirSync(join(user, "fake"), { recursive: true });
			symlinkSync(original, join(user, "shortcut"));
			symlinkSync(join(home, "missing"), join(user, "broken"));
			symlinkSync(join(original, "SKILL.md"), join(user, "fake", "SKILL.md"));
			symlinkSync(join(home, "outside"), join(cwd, ".pi"));
			mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
			symlinkSync(original, join(cwd, ".agents", "skills", "redirect"));
			const rows = listSkills("pi", cwd);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("link");
			expect(readSkill("pi", cwd, rows[0]!.id).content).toBe(source);
			deleteSkill("pi", cwd, rows[0]!.id);
			expect(existsSync(join(user, "shortcut"))).toBe(false);
			expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe(source);
		},
	);

	it("bounds previews and renders untrusted instructions as selectable plain text", () => {
		install(join(user, "big"), '<img src="https://example.org">' + "x".repeat(550000));
		const preview = readSkill("pi", cwd, listSkills("pi", cwd)[0]!.id);
		expect(preview.truncated).toBe(true);
		expect(preview.content.length).toBe(512 * 1024);
		const html = renderToStaticMarkup(createElement(SkillContent, { preview }));
		expect(html).toContain("&lt;img");
		expect(html).toContain("512 KiB");
		expect(html).not.toMatch(/<img|<textarea|contenteditable/i);
	});

	it.each(["pi", "codex", "opencode", "grok"] as const)("uses the same skills title for %s", (kernel) => {
		const loading = renderToStaticMarkup(createElement(SkillsDialog, { kernel, cwd, onClose: vi.fn() }));
		expect(loading).toContain('<div class="dialog-header">技能管理</div>');
		expect(loading).not.toMatch(/新增|添加|编辑|保存/);
	});
});
