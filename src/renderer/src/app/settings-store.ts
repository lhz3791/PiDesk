import { create } from "zustand";

import type { HarnessId } from "@shared/domain/harness";
import {
	DEFAULT_UI_SETTINGS,
	isLocale,
	isTheme,
	type DiffMode,
	type Locale,
	type Theme,
	type UiSettings,
} from "@shared/domain/settings";

/**
 * Reads the initial appearance from the URL.
 *
 * The main process appends `?theme=…&locale=…` when loading the renderer (see
 * `createWindow`), so the first paint already matches the stored preferences
 * instead of flashing the defaults. The authoritative copy still lives in the
 * main process and arrives through `initialize()`.
 */
function initialSettings(): UiSettings {
	// `window` exists but `location` may not (node-environment tests).
	if (typeof window === "undefined" || !window.location) return { ...DEFAULT_UI_SETTINGS };
	const params = new URLSearchParams(window.location.search);
	const theme = params.get("theme");
	const locale = params.get("locale");
	return {
		locale: isLocale(locale) ? locale : DEFAULT_UI_SETTINGS.locale,
		theme: isTheme(theme) ? theme : DEFAULT_UI_SETTINGS.theme,
		// Not part of the bootstrap URL: the stored value arrives with
		// `initialize()`, which runs before the diff pane can be opened.
		diffMode: DEFAULT_UI_SETTINGS.diffMode,
		pinnedSessions: DEFAULT_UI_SETTINGS.pinnedSessions,
		foldedProjects: DEFAULT_UI_SETTINGS.foldedProjects,
		defaultHarness: DEFAULT_UI_SETTINGS.defaultHarness,
	};
}

/** Writes the appearance to the document root; CSS keys off these attributes. */
export function applyUiSettings(settings: UiSettings): void {
	if (typeof document === "undefined") return;
	document.documentElement.dataset.theme = settings.theme;
	document.documentElement.lang = settings.locale === "zh" ? "zh-CN" : "en";
}

const initial = initialSettings();
/** StrictMode (and a reloaded page) must not add a second appearance listener. */
let appearanceListenerAttached = false;

/** Called once before React renders, so there is no unstyled/light-dark flash. */
export function applyInitialUi(): void {
	applyUiSettings(initial);
}

interface UiStore extends UiSettings {
	/** True once the persisted settings have been read. */
	loaded: boolean;
	/** True once the user changed something, so a slow load cannot undo it. */
	dirty: boolean;
	initialize(): Promise<void>;
	setLocale(locale: Locale): Promise<void>;
	setTheme(theme: Theme): Promise<void>;
	setDiffMode(mode: DiffMode): Promise<void>;
	setAutoUpdateKernels(enabled: boolean): Promise<void>;
	/** Saves the built-in harness used when starting new sessions. */
	setDefaultHarness(harness: HarnessId): Promise<void>;
	/** Pins or unpins one session in the rail; the set survives a restart. */
	togglePinnedSession(path: string): Promise<void>;
	/** Folds or unfolds one project in the rail; the choice survives a restart. */
	toggleFoldedProject(key: string): Promise<void>;
	/** Drops paths that no longer exist as live sessions (archived, deleted). */
	unpinSessions(paths: string[]): Promise<void>;
}

export const useUiStore = create<UiStore>((set, get) => ({
	...initial,
	loaded: false,
	dirty: false,

	async initialize() {
		if (!appearanceListenerAttached) {
			appearanceListenerAttached = true;
			// Another window changed the palette or the language. The main process is
			// authoritative, so the change lands here the same way a local one does.
			window.pi.onUiSettings((settings) => {
				applyUiSettings(settings);
				set({ ...settings, loaded: true });
			});
		}
		try {
			const settings = await window.pi.getUiSettings();
			// A toggle before the first read finished wins over the stored value.
			if (get().dirty) return;
			applyUiSettings(settings);
			set({ ...settings, loaded: true });
		} catch {
			// The defaults from the URL are still usable.
			applyUiSettings(get());
			set({ loaded: true });
		}
	},

	async setLocale(locale) {
		applyUiSettings({
			locale,
			theme: get().theme,
			diffMode: get().diffMode,
			pinnedSessions: get().pinnedSessions,
			foldedProjects: get().foldedProjects,
			defaultHarness: get().defaultHarness,
		});
		set({ locale, dirty: true });
		await persist({ locale }, set, get);
	},

	async setTheme(theme) {
		applyUiSettings({
			locale: get().locale,
			theme,
			diffMode: get().diffMode,
			pinnedSessions: get().pinnedSessions,
			foldedProjects: get().foldedProjects,
			defaultHarness: get().defaultHarness,
		});
		set({ theme, dirty: true });
		await persist({ theme }, set, get);
	},

	async setDiffMode(diffMode) {
		set({ diffMode, dirty: true });
		await persist({ diffMode }, set, get);
	},

	async setAutoUpdateKernels(enabled) {
		const saved = await window.pi.setUiSettings({ autoUpdateKernels: enabled });
		set({ autoUpdateKernels: saved.autoUpdateKernels });
	},

	async setDefaultHarness(defaultHarness) {
		set({ defaultHarness, dirty: true });
		await persist({ defaultHarness }, set, get);
	},

	async togglePinnedSession(path) {
		const pinned = get().pinnedSessions.includes(path)
			? get().pinnedSessions.filter((entry) => entry !== path)
			: [...get().pinnedSessions, path];
		set({ pinnedSessions: pinned, dirty: true });
		await persist({ pinnedSessions: pinned }, set, get);
	},

	async unpinSessions(paths) {
		if (paths.length === 0) return;
		const gone = new Set(paths);
		const pinned = get().pinnedSessions.filter((entry) => !gone.has(entry));
		if (pinned.length === get().pinnedSessions.length) return;
		set({ pinnedSessions: pinned, dirty: true });
		await persist({ pinnedSessions: pinned }, set, get);
	},

	async toggleFoldedProject(key) {
		const folded = get().foldedProjects.includes(key)
			? get().foldedProjects.filter((entry) => entry !== key)
			: [...get().foldedProjects, key];
		set({ foldedProjects: folded, dirty: true });
		await persist({ foldedProjects: folded }, set, get);
	},
}));

/** Persists a partial change and adopts whatever the main process accepted. */
async function persist(
	patch: Partial<UiSettings>,
	set: (partial: Partial<UiStore>) => void,
	get: () => UiStore,
): Promise<void> {
	try {
		const saved = await window.pi.setUiSettings(patch);
		// A newer toggle may have landed while this request was in flight.
		const stale = Object.entries(patch).some(([key, value]) => get()[key as keyof UiSettings] !== value);
		if (stale) return;
		applyUiSettings(saved);
		set(saved);
	} catch {
		// The optimistic value stays on screen; the next launch uses the old one.
	}
}

export function resetUiStore(): void {
	appearanceListenerAttached = false;
	useUiStore.setState(useUiStore.getInitialState(), true);
}
