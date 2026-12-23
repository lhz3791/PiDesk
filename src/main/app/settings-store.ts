/**
 * The desktop's own settings file: its shape, its guards, and the validated UI
 * preferences the rest of the app reads.
 *
 * The file is plain JSON on disk and can be hand-edited or truncated by another
 * tool, so every field passes through a normalization step that keeps the rest
 * of the app able to trust the stored shape.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { appState } from "./state";

import {
	DEFAULT_UI_SETTINGS,
	isDiffMode,
	isHarnessId,
	isLocale,
	isStringList,
	isTheme,
	type UiSettings,
} from "@shared/domain/settings";

export const SETTINGS_FILE = "desktop-settings.json";

export interface StoredSettings {
	lastCwd?: string;
	/** Folders open at once, in switcher order; `lastCwd` is the newest of them. */
	openWorkspaces?: string[];
	/** Key of the folder the app last showed (its path on the local host). */
	activeWorkspace?: string;
	/** Folders opened before, newest first; the switcher offers them as shortcuts. */
	recentCwds?: string[];
	locale?: string;
	theme?: string;
	diffMode?: string;
	/** Session paths pinned in the rail; only trusted session paths are written here. */
	pinnedSessions?: string[];
	/** Folder paths whose rail group the user folded away. */
	foldedProjects?: string[];
	/** Built-in harness used when starting a new session. */
	defaultHarness?: string;
	autoUpdateKernels?: boolean;
}

/** Import local preferences once from the legacy desktop profile. Keep any
 * legacy credentials or run journal untouched in the old directory. */
export function importDesktopSettings(profile: string): void {
	const target = join(profile, SETTINGS_FILE);
	const source = join(dirname(profile), "pidesk", SETTINGS_FILE);
	if (existsSync(target) || !existsSync(source)) return;
	const settings = normalizeSettings(JSON.parse(readFileSync(source, "utf8")));
	writeFileSync(target, JSON.stringify(settings, null, 2), { flag: "wx", mode: 0o600 });
}

function settingsFile(): string {
	return join(appState.host.profile, SETTINGS_FILE);
}

/** Read once per run: settings are queried from several helpers. */
let cachedSettings: StoredSettings | undefined;

export function readSettings(): StoredSettings {
	if (cachedSettings) return cachedSettings;
	try {
		const parsed: unknown = JSON.parse(readFileSync(settingsFile(), "utf8"));
		cachedSettings = normalizeSettings(parsed);
	} catch {
		cachedSettings = {};
	}
	return cachedSettings;
}

/**
 * Keeps the rest of the app able to trust the stored shape. The file is plain
 * JSON on disk and can be hand-edited or truncated by another tool; passing a
 * non-string `lastCwd` to `existsSync` used to throw during startup.
 */
function normalizeSettings(value: unknown): StoredSettings {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const raw = value as Record<string, unknown>;
	const settings: StoredSettings = {};
	if (typeof raw.lastCwd === "string") settings.lastCwd = raw.lastCwd;
	if (Array.isArray(raw.openWorkspaces)) {
		settings.openWorkspaces = raw.openWorkspaces.filter(
			(entry): entry is string => typeof entry === "string" && entry.length > 0,
		);
	}
	if (typeof raw.activeWorkspace === "string") settings.activeWorkspace = raw.activeWorkspace;
	if (Array.isArray(raw.recentCwds)) {
		settings.recentCwds = raw.recentCwds.filter((entry): entry is string => typeof entry === "string");
	}
	if (typeof raw.locale === "string") settings.locale = raw.locale;
	if (typeof raw.theme === "string") settings.theme = raw.theme;
	if (typeof raw.diffMode === "string") settings.diffMode = raw.diffMode;
	if (isStringList(raw.pinnedSessions)) {
		// The file is hand-editable, so only well-formed non-empty paths survive, and
		// a runaway list stays bounded instead of growing the settings file forever.
		settings.pinnedSessions = boundedPaths(raw.pinnedSessions);
	}
	if (isStringList(raw.foldedProjects)) settings.foldedProjects = boundedPaths(raw.foldedProjects);
	if (typeof raw.defaultHarness === "string") settings.defaultHarness = raw.defaultHarness;
	if (typeof raw.autoUpdateKernels === "boolean") settings.autoUpdateKernels = raw.autoUpdateKernels;
	return settings;
}

/**
 * Paths stored in settings come from a hand-editable file: blanks are dropped
 * and the list is capped, so a stray write cannot grow it without end.
 */
export function boundedPaths(paths: readonly string[]): string[] {
	return paths.filter((entry) => entry.length > 0).slice(0, 200);
}

export function writeSettings(patch: Partial<StoredSettings>): StoredSettings {
	const next = { ...readSettings(), ...patch };
	cachedSettings = next;
	try {
		writeFileSync(settingsFile(), JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
		chmodSync(settingsFile(), 0o600);
	} catch {
		// Settings are best-effort.
	}
	return next;
}

/** Validated UI preferences, with defaults for a first run or a corrupt file. */
export function uiSettings(): UiSettings {
	const settings = readSettings();
	return {
		locale: pickSetting(settings.locale, isLocale, DEFAULT_UI_SETTINGS.locale),
		theme: pickSetting(settings.theme, isTheme, DEFAULT_UI_SETTINGS.theme),
		diffMode: pickSetting(settings.diffMode, isDiffMode, DEFAULT_UI_SETTINGS.diffMode),
		pinnedSessions: settings.pinnedSessions ?? DEFAULT_UI_SETTINGS.pinnedSessions,
		foldedProjects: settings.foldedProjects ?? DEFAULT_UI_SETTINGS.foldedProjects,
		autoUpdateKernels: settings.autoUpdateKernels === true,
		defaultHarness: pickSetting(settings.defaultHarness, isHarnessId, DEFAULT_UI_SETTINGS.defaultHarness),
	};
}

export function patchUiSettings(patch: Partial<UiSettings>): UiSettings {
	const current = uiSettings();
	const next = {
		...current,
		locale: pickSetting(patch.locale, isLocale, current.locale),
		theme: pickSetting(patch.theme, isTheme, current.theme),
		diffMode: pickSetting(patch.diffMode, isDiffMode, current.diffMode),
		pinnedSessions: isStringList(patch.pinnedSessions) ? boundedPaths(patch.pinnedSessions) : current.pinnedSessions,
		foldedProjects: isStringList(patch.foldedProjects) ? boundedPaths(patch.foldedProjects) : current.foldedProjects,
		autoUpdateKernels:
			typeof patch.autoUpdateKernels === "boolean" ? patch.autoUpdateKernels : current.autoUpdateKernels,
		defaultHarness: pickSetting(patch.defaultHarness, isHarnessId, current.defaultHarness),
	};
	writeSettings(next);
	return next;
}

/** One UI preference: the stored value when it passes its guard, else the fallback. */
export function pickSetting<T extends string>(
	value: string | undefined,
	guard: (candidate: unknown) => candidate is T,
	fallback: T,
): T {
	return guard(value) ? value : fallback;
}
