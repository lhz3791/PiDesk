import { createContext } from "react";

/**
 * Overrides the workspace root used to resolve relative/local Markdown media.
 * Split panes and archived-session previews belong to their own workspace, so
 * they provide their `cwd` here instead of reading the active column's `cwd`.
 */
export const TranscriptCwdContext = createContext<string | undefined>(undefined);
