/**
 * Byte sizes as the viewer's footer shows them: one decimal past the byte
 * range, no decimals where the number is already large enough to read.
 */
export function formatFileSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "?";
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes;
	let unit = -1;
	do {
		value /= 1024;
		unit += 1;
	} while (value >= 1024 && unit < units.length - 1);
	return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
