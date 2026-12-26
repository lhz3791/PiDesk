import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	lstatSync,
	openSync,
	readSync,
	readdirSync,
	realpathSync,
	rmSync,
	unlinkSync,
	type Stats,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import type { KernelId, SkillPreview, SkillSummary } from "@shared/protocol/types";
import { kernelConfigDir } from "../../platform/kernel-config";

interface Root {
	path: string;
	scope: SkillSummary["scope"];
}

interface Installation extends SkillSummary {
	manifest: string;
}

const HEADER_LIMIT = 16 * 1024;
const PREVIEW_LIMIT = 512 * 1024;

function roots(kernel: KernelId, cwd: string): Root[] {
	const profile = kernelConfigDir(kernel);
	const home = homedir();
	const folders: Root[] = [];
	if (profile) folders.push({ path: join(profile, "skills"), scope: "user" });
	folders.push({ path: join(home, ".agents", "skills"), scope: "shared" });
	// Project metadata must not redirect the manager to an unrelated directory.
	const project = realpathSync(cwd);
	for (const name of [`.${kernel}`, ".agents"]) {
		const parent = join(project, name);
		const path = join(parent, "skills");
		if (!folders.some((root) => root.path === path) && inspect(parent)?.isDirectory()) {
			folders.push({ path, scope: "project" });
		}
	}
	return folders;
}

function inspect(path: string): Stats | undefined {
	return lstatSync(path, { throwIfNoEntry: false });
}

function preview(path: string, limit: number): SkillPreview {
	const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	try {
		const buffer = Buffer.alloc(limit + 1);
		const size = readSync(fd, buffer);
		return { content: buffer.toString("utf8", 0, Math.min(size, limit)), truncated: size > limit };
	} finally {
		closeSync(fd);
	}
}

// Frontmatter is a display hint only. Neither names nor values determine file paths.
function metadata(text: string): Pick<SkillSummary, "description" | "name"> {
	const header = /^\uFEFF?---\s*?\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? "";
	const field = (key: string) => {
		const match = new RegExp(`^${key}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)`, "m").exec(header);
		return (match?.[1] ?? "")
			.replace(/^[>|][-+]?\s+/, "")
			.trim()
			.replace(/^(['"])(.*)\1$/s, "$2")
			.replace(/\s+/g, " ");
	};
	return { name: field("name").slice(0, 128), description: field("description").slice(0, 1024) };
}

function fingerprint(info: Stats): number[] {
	return [info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs];
}

function* discover(kernel: KernelId, cwd: string): Generator<Installation> {
	// A single private or disappearing file must not hide skills in other roots.
	let firstError: unknown;
	let found = false;
	function probe<T>(read: () => T): T | undefined {
		try {
			return read();
		} catch (error) {
			firstError ??= error;
			return undefined;
		}
	}

	function* walk(root: Root, dir: string, depth: number): Generator<Installation> {
		if (depth > 16 || !probe(() => inspect(dir))?.isDirectory()) return;
		for (const entry of probe(() => readdirSync(dir)) ?? []) {
			if (entry.startsWith(".") || entry === "node_modules") continue;
			const path = join(dir, entry);
			const info = probe(() => inspect(path));
			if (!info) continue;
			const link = info.isSymbolicLink();
			if (link && root.scope === "project") continue;
			let manifest: string;
			if (link || info.isDirectory()) {
				manifest = join(path, "SKILL.md");
				// Never traverse linked trees, including stale links left by uninstallers.
				if (link) {
					try {
						manifest = join(realpathSync(path), "SKILL.md");
					} catch {
						continue;
					}
				} else if (!probe(() => inspect(manifest))) {
					yield* walk(root, path, depth + 1);
					continue;
				}
			} else if (kernel === "pi" && depth === 0 && info.isFile() && entry.endsWith(".md")) {
				manifest = path;
			} else continue;

			const file = probe(() => inspect(manifest));
			if (!file?.isFile()) continue;
			const header = probe(() => preview(manifest, HEADER_LIMIT).content);
			if (header === undefined) continue;
			const { name, description } = metadata(header);
			// Loose Markdown files may just be documentation for the collection.
			if (manifest === path && !description) continue;
			const kind = link ? "link" : manifest === path ? "file" : "directory";
			const id = createHash("sha256")
				.update(JSON.stringify([kernel, path, kind, fingerprint(info), fingerprint(file), header]))
				.digest("hex");
			found = true;
			yield {
				id,
				name: name || basename(path, kind === "file" ? ".md" : ""),
				description,
				kind,
				path,
				scope: root.scope,
				manifest,
			};
		}
	}

	for (const root of roots(kernel, cwd)) yield* walk(root, root.path, 0);
	if (!found && firstError) throw firstError;
}

export function listSkills(kernel: KernelId, cwd: string): SkillSummary[] {
	return Array.from(discover(kernel, cwd), ({ manifest: _, ...row }) => row).sort((a, b) =>
		a.name.localeCompare(b.name),
	);
}

// Resolve against a fresh scan, so a stale selection cannot delete a replacement.
function resolveSkill(kernel: KernelId, cwd: string, id: string): Installation {
	for (const row of discover(kernel, cwd)) {
		if (row.id === id) return row;
	}
	throw new Error("Skill changed or no longer exists");
}

export function readSkill(kernel: KernelId, cwd: string, id: string): SkillPreview {
	return preview(resolveSkill(kernel, cwd, id).manifest, PREVIEW_LIMIT);
}

export function deleteSkill(kernel: KernelId, cwd: string, id: string): void {
	const row = resolveSkill(kernel, cwd, id);
	if (row.kind === "directory") rmSync(row.path, { recursive: true });
	else unlinkSync(row.path);
}
