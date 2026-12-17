/**
 * Invalidates an in-flight preview read.
 *
 * The file/diff viewer and the archived-session preview share one column, so a
 * click that replaces either must make the older read drop its late answer.
 */
let sequence = 0;

export function beginPreviewRead(): number {
	return ++sequence;
}

export function isPreviewReadCurrent(request: number): boolean {
	return request === sequence;
}
