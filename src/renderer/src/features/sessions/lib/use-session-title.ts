/**
 * The title of the session pi has open, read from the store.
 *
 * The topbar, the rail's active row and the focused pane header all name the
 * same session, so they read it through one hook: three copies of the same
 * selectors drifted apart in what they subscribed to, and a title that lagged a
 * streamed first message in only one of them looked like a bug in the title.
 */
import { useMemo } from "react";

import type { SessionSummary } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useUiStore } from "../../../app/settings-store";
import { activeSessionTitle, sessionTitle } from "./session-title";

export function useActiveSessionTitle(openingPath?: string, readOnly?: SessionSummary): string {
	const locale = useUiStore((state) => state.locale);
	const sessionName = usePiStore((state) => state.session?.sessionName);
	const activePath = usePiStore((state) => state.activePath);
	const sessions = usePiStore((state) => state.sessions);
	// A cross-project click precedes adoption of that project's listing.
	const workspaces = usePiStore((state) => (openingPath ? state.workspaces : undefined));
	const openingEntry = useMemo(() => {
		if (!openingPath || !workspaces) return;
		const local = sessions.find((row) => row.path === openingPath);
		if (local) return local;
		for (const view of Object.values(workspaces)) {
			const row = view.sessions.find((entry) => entry.path === openingPath);
			if (row) return row;
		}
	}, [openingPath, sessions, workspaces]);
	// A primitive selector: subscribing to `items` would re-render on every
	// streamed token, while the title only changes with the first user message.
	const firstUserMessage = usePiStore((state) => state.items.find((item) => item.kind === "user")?.text ?? "");
	return useMemo(() => {
		if (readOnly) return sessionTitle(readOnly, locale);
		if (openingPath) return openingEntry ? sessionTitle(openingEntry, locale) : "";
		return activeSessionTitle({ sessionName, sessionFile: activePath }, sessions, firstUserMessage, locale);
	}, [readOnly, openingPath, openingEntry, sessionName, activePath, sessions, firstUserMessage, locale]);
}
