import { statSync } from "node:fs";

/** True when `path` exists as a regular file; an unreadable path reads as false. */
export function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}
