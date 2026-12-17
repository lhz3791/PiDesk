/** The private Tauri ↔ Node pipe. IDs include the page instance so replies
 * from a previous page cannot satisfy a request after a WebView reload. */
export type DesktopFrame =
	| { kind: "event"; channel: string; payload: unknown }
	| { kind: "reply"; id: string; data?: unknown; error?: string }
	| { kind: "closed" };
