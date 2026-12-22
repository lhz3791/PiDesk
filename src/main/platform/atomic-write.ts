/**
 * Atomic file writer that preserves dotfiles symlinks and cleans up temporary
 * files if the final rename fails.
 */
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Resolves symlink targets so atomic rename updates the real file instead of replacing the link. */
function resolveWriteTarget(path: string): string {
	try {
		if (lstatSync(path).isSymbolicLink()) return realpathSync(path);
	} catch {
		// Target does not exist yet or symlink is dangling; write directly to `path`.
	}
	return path;
}

export function writeFileAtomic(path: string, content: string, mode = 0o600): void {
	const target = resolveWriteTarget(path);
	mkdirSync(dirname(target), { recursive: true });
	const tmp = `${target}.${randomUUID()}.tmp`;
	try {
		writeFileSync(tmp, content, { encoding: "utf8", mode });
		renameSync(tmp, target);
	} catch (error) {
		try {
			unlinkSync(tmp);
		} catch {
			// Best-effort cleanup so failed writes never leak secrets in temp files.
		}
		throw error;
	}
}
