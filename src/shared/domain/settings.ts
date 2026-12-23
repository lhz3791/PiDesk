/**
 * Desktop UI preferences.
 *
 * Kept in the shared layer because the backend persists them (and applies the
 * theme to the native window), the desktop bridge exposes them, and the renderer
 * translates its interface with them.
 */

import { isHarnessId, type HarnessId } from "./harness";

export type Locale = "zh" | "en";
export type Theme = "light" | "dark";
/**
 * How a git comparison is laid out: one column with the unified hunks, or the
 * old and new sides side by side. The choice is a preference, so it survives a
 * restart like the theme does.
 */
export type DiffMode = "unified" | "split";

export interface UiSettings {
	locale: Locale;
	theme: Theme;
	diffMode: DiffMode;
	/** Session file paths pinned to the top of their project folder; survives a restart. */
	pinnedSessions: string[];
	/**
	 * Workspace keys (the folder's path) whose session list the rail keeps folded.
	 * The list holds what the user folded, not what is open, so a project seen for
	 * the first time still starts expanded.
	 */
	foldedProjects: string[];
	/** Built-in harness selected when creating a new session. */
	defaultHarness: HarnessId;
	autoUpdateKernels?: boolean;
}

/** Chinese, the light theme, the one-column diff, no pins, every project open and pi are the defaults. */
export const DEFAULT_UI_SETTINGS: UiSettings = {
	locale: "zh",
	theme: "light",
	diffMode: "unified",
	pinnedSessions: [],
	foldedProjects: [],
	defaultHarness: "pi",
	autoUpdateKernels: false,
};

export function isLocale(value: unknown): value is Locale {
	return value === "zh" || value === "en";
}

export function isTheme(value: unknown): value is Theme {
	return value === "light" || value === "dark";
}

export function isDiffMode(value: unknown): value is DiffMode {
	return value === "unified" || value === "split";
}

export function isStringList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

export { isHarnessId };
