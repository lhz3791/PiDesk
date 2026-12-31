/**
 * The shared helper singletons.
 *
 * The Tauri one-shot helper assigns `profile` and `workspaces` before any command
 * runs, so the fields are plain values rather than promises or accessors.
 */
import type { WorkspaceRegistry } from "../features/workspace";

export interface AppState {
	profile: string;
	/** The folder registry, created after the profile path is known. */
	workspaces: WorkspaceRegistry;
}

export const appState: AppState = {
	profile: "",
	workspaces: undefined as unknown as WorkspaceRegistry,
};
