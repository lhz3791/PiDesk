/**
 * Classification and path resolution for links rendered in assistant Markdown.
 *
 * External `http(s)` and `mailto:` links open via the OS opener. Local paths
 * (relative, repo-root, absolute, `file://`, `sandbox:`) resolve against the
 * session workspace or approved external roots so previewable workspace files
 * open inline in `FilePane` and everything else opens via `pi:open-path`.
 */
import { classifyLocalPath, normalizeSegments, WINDOWS_DRIVE_PATH } from "./markdown-local";

/** Only http(s) and mailto links from model markdown may invoke the OS external URL opener. */
export function isExternalHref(href: string | undefined): href is string {
	return typeof href === "string" && /^(?:https?:\/\/|mailto:)/i.test(href.trim());
}

export type MarkdownLinkTarget =
	{ kind: "external"; url: string } | { kind: "local"; path: string; explicitAbsolute: boolean } | { kind: "invalid" };

export interface ResolvedLocalLink {
	path: string;
	inCwd: boolean;
	isDirectoryHint: boolean;
}

const PREVIEWABLE_EXTENSIONS = new Set([
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"bmp",
	"ico",
	"svg",
	"avif",
	"txt",
	"md",
	"markdown",
	"mdx",
	"json",
	"jsonc",
	"jsonl",
	"yaml",
	"yml",
	"toml",
	"ini",
	"cfg",
	"conf",
	"env",
	"csv",
	"tsv",
	"log",
	"xml",
	"html",
	"htm",
	"css",
	"scss",
	"less",
	"js",
	"cjs",
	"mjs",
	"jsx",
	"ts",
	"cts",
	"mts",
	"tsx",
	"py",
	"pyi",
	"rs",
	"go",
	"java",
	"kt",
	"c",
	"h",
	"cc",
	"cpp",
	"hpp",
	"cs",
	"rb",
	"php",
	"swift",
	"sh",
	"bash",
	"zsh",
	"fish",
	"ps1",
	"sql",
	"graphql",
	"gql",
	"diff",
	"patch",
	"vue",
	"svelte",
	"astro",
	"dockerfile",
	"gitignore",
	"editorconfig",
]);

const PREVIEWABLE_FILENAMES = new Set([
	"README",
	"LICENSE",
	"CHANGELOG",
	"Makefile",
	"Dockerfile",
	"Justfile",
	"Procfile",
	"AGENTS",
	"CLAUDE",
]);

/** Classifies a Markdown `<a href>` target into external URL, local path, or invalid. */
export function classifyMarkdownLink(href: string | undefined): MarkdownLinkTarget {
	const trimmed = href?.trim() ?? "";
	if (!trimmed) return { kind: "invalid" };
	if (isExternalHref(trimmed)) return { kind: "external", url: trimmed };
	const local = classifyLocalPath(trimmed);
	if (local.kind !== "local") return { kind: "invalid" };
	const explicitAbsolute = /^(?:file:\/\/|sandbox:)/i.test(trimmed) || WINDOWS_DRIVE_PATH.test(trimmed);
	return { kind: "local", path: local.path, explicitAbsolute };
}

function joinWithCwd(baseCwd: string, parts: string[]): string {
	const trimmed = baseCwd.replace(/[\\/]+$/, "");
	if (parts.length === 0) return trimmed || "/";
	const sep = baseCwd.includes("\\") ? "\\" : "/";
	return `${trimmed}${sep}${parts.join(sep)}`;
}

function isPrefixSegments(prefix: string[], target: string[], caseInsensitive = false): boolean {
	if (target.length < prefix.length) return false;
	return prefix.every((segment, index) => {
		const other = target[index]!;
		return caseInsensitive ? segment.toLowerCase() === other.toLowerCase() : segment === other;
	});
}

/**
 * Resolves a local Markdown link against `cwd` and optional `openWorkspaces`.
 * Returns `null` when a relative link escapes `cwd` or lacks a base directory.
 */
export function resolveLocalLinkTarget(
	link: Extract<MarkdownLinkTarget, { kind: "local" }>,
	cwd: string | undefined,
	openWorkspaces: readonly string[] = [],
): ResolvedLocalLink | null {
	const raw = link.path.trim();
	if (!raw) return null;
	const isDirectoryHint = /[\\/]$/.test(raw);
	const targetRaw = raw.replaceAll("\\", "/");
	const cwdTrimmed = cwd?.trim() ?? "";
	const rootRaw = cwdTrimmed.replaceAll("\\", "/").replace(/\/+$/, "");

	// Windows drive path (`D:/proj/docs/a.md`).
	if (/^[a-zA-Z]:\//.test(targetRaw)) {
		const drive = targetRaw.slice(0, 2);
		const targetParts = normalizeSegments(targetRaw.slice(3));
		if (!targetParts) return null;
		if (/^[a-zA-Z]:(?:\/|$)/.test(rootRaw) && rootRaw.slice(0, 2).toLowerCase() === drive.toLowerCase()) {
			const rootParts = normalizeSegments(rootRaw.slice(3));
			if (rootParts && isPrefixSegments(rootParts, targetParts, true)) {
				const relParts = targetParts.slice(rootParts.length);
				return { path: joinWithCwd(cwdTrimmed, relParts), inCwd: true, isDirectoryHint };
			}
		}
		return {
			path: targetParts.length ? `${drive}/${targetParts.join("/")}` : `${drive}/`,
			inCwd: false,
			isDirectoryHint,
		};
	}

	// POSIX absolute path (`/home/user/proj/a.md`, `/mnt/data/x.glb`) or repo-root path (`/README.md`).
	if (targetRaw.startsWith("/")) {
		const targetParts = normalizeSegments(targetRaw.slice(1));
		if (!targetParts || targetParts.length === 0) return null;
		if (rootRaw.startsWith("/")) {
			const rootParts = normalizeSegments(rootRaw.slice(1));
			if (rootParts && isPrefixSegments(rootParts, targetParts)) {
				return { path: `/${targetParts.join("/")}`, inCwd: true, isDirectoryHint };
			}
		}
		if (link.explicitAbsolute) {
			return { path: `/${targetParts.join("/")}`, inCwd: false, isDirectoryHint };
		}
		if (targetParts[0] === "mnt" && targetParts[1] === "data" && targetParts.length >= 2) {
			return { path: `/${targetParts.join("/")}`, inCwd: false, isDirectoryHint };
		}
		for (const ws of openWorkspaces) {
			const wsNorm = ws.trim().replaceAll("\\", "/").replace(/\/+$/, "");
			if (!wsNorm.startsWith("/")) continue;
			const wsParts = normalizeSegments(wsNorm.slice(1));
			if (wsParts && wsParts.length > 0 && isPrefixSegments(wsParts, targetParts)) {
				return { path: `/${targetParts.join("/")}`, inCwd: false, isDirectoryHint };
			}
		}
		if (!cwdTrimmed) return null;
		return { path: joinWithCwd(cwdTrimmed, targetParts), inCwd: true, isDirectoryHint };
	}

	// Relative path (`./docs/a.md`, `output/model.glb`).
	if (!cwdTrimmed) return null;
	const relativeParts = normalizeSegments(targetRaw);
	if (!relativeParts || relativeParts.length === 0) return null;
	return { path: joinWithCwd(cwdTrimmed, relativeParts), inCwd: true, isDirectoryHint };
}

/** True when `FilePane` can preview the file cleanly as text or an image. */
export function isPreviewableFilePath(filePath: string): boolean {
	const normalized = filePath.replaceAll("\\", "/");
	const lastSlash = normalized.lastIndexOf("/");
	const basename = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
	if (!basename) return false;
	if (PREVIEWABLE_FILENAMES.has(basename)) return true;
	const dot = basename.lastIndexOf(".");
	if (dot === -1) return false;
	const ext = basename.slice(dot + 1).toLowerCase();
	return PREVIEWABLE_EXTENSIONS.has(ext);
}

/** Converts an absolute filesystem path into an encoded `file:///` URI for `<a href>`. */
export function toFileHref(absPath: string): string {
	const normalized = absPath.replaceAll("\\", "/");
	if (/^[a-zA-Z]:\//.test(normalized)) {
		const drive = normalized.slice(0, 2);
		const rest = normalized
			.slice(3)
			.split("/")
			.filter(Boolean)
			.map((segment) => encodeURIComponent(segment))
			.join("/");
		return rest ? `file:///${drive}/${rest}` : `file:///${drive}/`;
	}
	const rest = normalized
		.replace(/^\/+/, "")
		.split("/")
		.filter(Boolean)
		.map((segment) => encodeURIComponent(segment))
		.join("/");
	return `file:///${rest}`;
}
