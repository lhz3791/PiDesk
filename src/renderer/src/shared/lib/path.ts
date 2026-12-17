/**
 * Path labels for the renderer.
 *
 * The UI only ever needs the last segment of a path: the name of a folder chip,
 * a file viewer's title, or the row a failed batch action names. Splitting on
 * both separators keeps the helper honest on Windows paths handed over from the
 * main process.
 */
export function lastPathSegment(path: string): string {
	return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
}

/**
 * The absolute path of a repository-relative one.
 *
 * Git spells its paths with forward slashes even on Windows, and an absolute
 * Windows path accepts either separator, so joining with `/` is enough — and it
 * cannot mangle the drive letter the way normalising would.
 */
export function absolutePathOf(root: string, relative: string): string {
	if (!root) return relative;
	return `${root.replace(/[/\\]+$/, "")}/${relative.replace(/^[/\\]+/, "")}`;
}
