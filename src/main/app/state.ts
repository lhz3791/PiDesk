/**
 * The shared helper singletons.
 *
 * The Tauri one-shot helper assigns `host` and `workspaces` before any command
 * runs, so the fields are plain values rather than promises or accessors.
 */
import type { DesktopHost } from "./host";
import type { WorkspaceRegistry } from "../features/workspace";

export interface AppState {
	host: DesktopHost;
	/** The folder registry, created after the profile path is known. */
	workspaces: WorkspaceRegistry;
}

export const appState: AppState = {
	host: undefined as unknown as DesktopHost,
	workspaces: undefined as unknown as WorkspaceRegistry,
};
