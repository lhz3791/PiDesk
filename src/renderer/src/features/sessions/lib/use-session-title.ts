/**
 * The title of the session pi has open, read from the store.
 *
 * The topbar, the rail's active row and the focused pane header all name the
 * same session, so they read it through one hook: three copies of the same
 * selectors drifted apart in what they subscribed to, and a title that lagged a
 * streamed first message in only one of them looked like a bug in the title.
 */
import { useMemo } from "react";

import { usePiStore } from "../../../app/store";
import { useUiStore } from "../../../app/settings-store";
import { activeSessionTitle } from "./session-title";

export function useActiveSessionTitle(): string {
	const locale = useUiStore((state) => state.locale);
	const sessionName = usePiStore((state) => state.session?.sessionName);
	const activePath = usePiStore((state) => state.activePath);
	const sessions = usePiStore((state) => state.sessions);
	// A primitive selector: subscribing to `items` would re-render on every
	// streamed token, while the title only changes with the first user message.
	const firstUserMessage = usePiStore((state) => state.items.find((item) => item.kind === "user")?.text ?? "");
	return useMemo(
		() => activeSessionTitle({ sessionName, sessionFile: activePath }, sessions, firstUserMessage, locale),
		[sessionName, activePath, sessions, firstUserMessage, locale],
	);
}
