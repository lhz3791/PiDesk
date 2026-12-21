/**
 * Shared path classification for media embedded in assistant Markdown.
 *
 * The WebView runs on `tauri://localhost`, so relative or absolute workspace
 * paths cannot be fetched directly; they are classified as local and resolved
 * to workspace-relative paths for `pi:files-preview`.
 */
export type LocalMarkdownPath = { kind: "local"; path: string } | { kind: "invalid" };

export const WINDOWS_DRIVE_PATH = /^[a-zA-Z]:[\\/]/;
export const URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
export const PROTOCOL_RELATIVE_HOST = /^\/\/(?:localhost|[^/\s]+\.[^/\s]+)(?:[/:?#]|$)/i;

/** Strips `?query` and `#hash` from a Markdown local path and decodes percent-escapes. */
export function cleanLocalPath(raw: string): string {
	const cut = raw.search(/[?#]/);
	const bare = cut === -1 ? raw : raw.slice(0, cut);
	try {
		return decodeURIComponent(bare);
	} catch {
		return bare;
	}
}

/** Converts a `file://` URI into a filesystem path (POSIX or Windows drive). */
export function pathFromFileUri(uri: string): string | null {
	const withoutScheme = uri.slice("file://".length);
	let path: string;
	if (withoutScheme.startsWith("/")) {
		path = withoutScheme;
	} else if (withoutScheme.toLowerCase().startsWith("localhost/")) {
		path = withoutScheme.slice("localhost".length);
	} else {
		// Reject remote UNC/host file URIs such as `file://evil.host/share/x.png`.
		return null;
	}
	const decoded = cleanLocalPath(path);
	// `file:///D:/foo/bar.png` carries a leading slash before the Windows drive letter.
	if (/^\/[a-zA-Z]:[\\/]/.test(decoded)) return decoded.slice(1);
	return decoded;
}

/** Converts a `sandbox:` URI (emitted by OpenAI/Codex models) into a filesystem path. */
export function pathFromSandboxUri(uri: string): string | null {
	let path: string;
	if (/^sandbox:\/\//i.test(uri)) {
		const withoutScheme = uri.slice("sandbox://".length);
		if (withoutScheme.startsWith("/")) {
			path = withoutScheme;
		} else if (withoutScheme.toLowerCase().startsWith("localhost/")) {
			path = withoutScheme.slice("localhost".length);
		} else {
			// Reject remote hosts such as `sandbox://evil.host/x`.
			return null;
		}
	} else {
		const withoutScheme = uri.slice("sandbox:".length);
		if (!withoutScheme.startsWith("/")) return null;
		path = withoutScheme;
	}
	const decoded = cleanLocalPath(path);
	if (/^\/[a-zA-Z]:[\\/]/.test(decoded)) return decoded.slice(1);
	return decoded;
}

/** Classifies a non-URL media or link source as a local filesystem path or invalid. */
export function classifyLocalPath(trimmed: string): LocalMarkdownPath {
	if (!trimmed) return { kind: "invalid" };
	// Reject UNC and protocol-relative network paths (`//host/share`, `\\host\share`).
	if (trimmed.startsWith("//") || trimmed.startsWith("\\\\")) return { kind: "invalid" };
	if (/^file:\/\//i.test(trimmed)) {
		const path = pathFromFileUri(trimmed);
		return path ? { kind: "local", path } : { kind: "invalid" };
	}
	if (/^sandbox:/i.test(trimmed)) {
		const path = pathFromSandboxUri(trimmed);
		return path ? { kind: "local", path } : { kind: "invalid" };
	}
	if (WINDOWS_DRIVE_PATH.test(trimmed)) {
		const path = cleanLocalPath(trimmed);
		return path ? { kind: "local", path } : { kind: "invalid" };
	}
	// Reject any other explicit URI scheme (`javascript:`, `blob:`, `data:text/html`, etc.).
	const colon = trimmed.indexOf(":");
	const slash = trimmed.search(/[\\/]/);
	if (URI_SCHEME.test(trimmed) && (slash === -1 || colon < slash)) {
		return { kind: "invalid" };
	}
	const path = cleanLocalPath(trimmed);
	return path ? { kind: "local", path } : { kind: "invalid" };
}

/** Collapses `.` and `..` segments; returns null if `..` climbs above the root. */
export function normalizeSegments(raw: string): string[] | null {
	const out: string[] = [];
	for (const part of raw.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (out.length === 0) return null;
			out.pop();
		} else {
			out.push(part);
		}
	}
	return out;
}

/**
 * Resolves a local Markdown media path into a clean workspace-relative path
 * suitable for `window.pi.previewFile(cwd, relativePath)`.
 *
 * Returns `null` when the path escapes the workspace or cannot be mapped into `cwd`.
 */
export function resolveWorkspacePath(localPath: string, cwd: string | undefined): string | null {
	const rootRaw = cwd?.trim().replaceAll("\\", "/").replace(/\/+$/, "");
	const targetRaw = localPath.trim().replaceAll("\\", "/");
	if (!rootRaw || !targetRaw) return null;

	// Windows absolute path (`D:/proj/docs/a.png`).
	if (/^[a-zA-Z]:\//.test(targetRaw)) {
		if (!/^[a-zA-Z]:\//.test(rootRaw)) return null;
		const targetDrive = targetRaw.slice(0, 2).toLowerCase();
		const rootDrive = rootRaw.slice(0, 2).toLowerCase();
		if (targetDrive !== rootDrive) return null;
		const targetParts = normalizeSegments(targetRaw.slice(3));
		const rootParts = normalizeSegments(rootRaw.slice(3));
		if (!targetParts || !rootParts || targetParts.length <= rootParts.length) return null;
		for (let i = 0; i < rootParts.length; i += 1) {
			if (targetParts[i]!.toLowerCase() !== rootParts[i]!.toLowerCase()) return null;
		}
		return targetParts.slice(rootParts.length).join("/");
	}

	// POSIX absolute path (`/home/user/proj/docs/a.png`) or repo-root Markdown path (`/docs/a.png`).
	if (targetRaw.startsWith("/")) {
		const targetParts = normalizeSegments(targetRaw.slice(1));
		if (!targetParts || targetParts.length === 0) return null;
		if (rootRaw.startsWith("/")) {
			const rootParts = normalizeSegments(rootRaw.slice(1));
			if (
				rootParts &&
				targetParts.length > rootParts.length &&
				rootParts.every((segment, index) => targetParts[index] === segment)
			) {
				return targetParts.slice(rootParts.length).join("/");
			}
			// Preserve `/mnt/data/...` deliverable paths so `files.rs` can preview them securely.
			if (targetParts[0] === "mnt" && targetParts[1] === "data" && targetParts.length > 2) {
				return `/${targetParts.join("/")}`;
			}
		}
		// Treat `/docs/a.png` as a repo-root-relative path (standard README convention);
		// the native `files.rs` handler strictly anchors reads inside `cwd`.
		return targetParts.join("/");
	}

	// Relative path (`./docs/a.png`, `docs/../assets/a.png`).
	const relativeParts = normalizeSegments(targetRaw);
	if (!relativeParts || relativeParts.length === 0) return null;
	return relativeParts.join("/");
}
