/**
 * The characters every candidate starts with, compared case-insensitively.
 *
 * Path completion uses it on both the local folder and a remote one, so the
 * rule cannot drift between the two browsers.
 */
export function sharedPrefix(names: readonly string[]): string {
	const first = names[0] ?? "";
	const reference = first.toLowerCase();
	let length = reference.length;
	for (const name of names.slice(1)) {
		const lower = name.toLowerCase();
		let index = 0;
		while (index < length && lower[index] === reference[index]) index += 1;
		length = index;
		if (length === 0) break;
	}
	return first.slice(0, length);
}
