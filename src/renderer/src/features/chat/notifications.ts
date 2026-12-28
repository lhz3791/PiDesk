import type { AgentSettledEvent } from "@shared/protocol/types";
import type { PiStore } from "../../app/store-types";
import { useUiStore } from "../../app/settings-store";
import { t } from "../../i18n";
import { activeSessionTitle, shortenTitle } from "../sessions/model";
import { isReplayingBufferedEvents, snapshotFor } from "./buffers";

/**
 * Tells the OS that a run finished.
 *
 * The user asked for a reminder because they switch away while pi works, so this
 * covers background sessions too: each notification quotes the question that
 * started the run, which is what makes a banner useful when several runs are
 * open. Notifications are best-effort; a platform without a notification service
 * simply shows nothing.
 */
export function notifyRunComplete(state: PiStore, event: AgentSettledEvent): void {
	// A replayed settle event describes a run that already reported itself; the
	// buffered events are only re-rendered when the user switches back.
	if (isReplayingBufferedEvents()) return;
	if (typeof window === "undefined" || typeof window.pi?.notify !== "function") return;
	const { sessionKey: key, cwd } = event;
	const path = event.sessionPath ?? settledSessionSource(state, key).file;
	const prompt = settledSessionPrompt(state, key, path);
	// With more than one folder open, the banner says which project spoke: the
	// prompt alone no longer identifies where the run belongs.
	const workspace = settledWorkspace(state, path);
	const title = workspace ? t("notify.doneTitleWorkspace", { workspace }) : t("notify.doneTitle");
	void window.pi
		.notify({ title, body: t("notify.doneBody", { prompt }), sessionKey: key, sessionPath: path, cwd })
		.catch(() => {
			// Nothing to recover from: the app already shows the finished run.
		});
}

/** Long enough for a real question at a glance, short enough to fit a banner. */
const NOTIFICATION_PROMPT_MAX = 80;

/**
 * What a notification quotes: the latest question of the session that finished.
 *
 * The first message no longer identifies a run — a long session asks many things,
 * and the one that just finished is the one the user needs to recognise. Falls
 * back to the session title when the view holds no user message (an extension- or
 * resume-triggered run, or a session whose transcript was not loaded).
 */
function settledSessionPrompt(state: PiStore, key: string | undefined, path: string | undefined): string {
	const { view } = settledSessionSource(state, key);
	// A prompt pi has not echoed yet is a queued follow-up: it starts its own run,
	// so quoting it here would label the wrong question.
	const last = view.items.findLast((item) => item.kind === "user" && !item.streaming)?.text ?? "";
	const prompt = last.replace(/\s+/g, " ").trim();
	return prompt ? shortenTitle(prompt, NOTIFICATION_PROMPT_MAX) : settledSessionTitle(state, key, path);
}

/**
 * The view a settle event belongs to, and the session file it describes.
 *
 * The open view describes only the session on screen. A background session is
 * read from the snapshot captured when it was left; one the UI never opened has
 * no view at all, and is then identified by the path on its event alone.
 */
function settledSessionSource(
	state: PiStore,
	key: string | undefined,
): { view: Pick<PiStore, "session" | "items">; file: string | undefined } {
	const isBackground = Boolean(key && key !== state.activeSessionKey);
	if (!isBackground) return { view: state, file: state.activePath };
	// A split pane holds a live transcript of its own; it is newer than the
	// snapshot captured the last time the session left the main column.
	const pane = state.extraPanes.find((entry) => entry.sessionKey === key);
	if (pane) return { view: pane.view, file: pane.path };
	const snapshot = snapshotFor(key);
	return {
		view: snapshot ?? { session: null, items: [] },
		file: snapshot?.session?.sessionFile ?? snapshot?.sessionPath,
	};
}

/**
 * The folder a session belongs to, when naming it helps.
 *
 * One workspace needs no name: every run is in the folder already on screen.
 * With several open, the label is the only thing in the banner that says which
 * project finished.
 */
function settledWorkspace(state: PiStore, path: string | undefined): string | undefined {
	if (!path || Object.keys(state.workspaces).length < 2) return undefined;
	// A task started in another project lives in a pane before it has a row in any
	// listing; the pane's own project is what the banner has to name.
	const pane = state.extraPanes.find((entry) => entry.path === path);
	const paneWorkspace = pane ? state.workspaces[pane.workspaceKey] : undefined;
	if (paneWorkspace) return paneWorkspace.label;
	for (const key of Object.keys(state.workspaces)) {
		const view = state.workspaces[key];
		if (!view) continue;
		// The active workspace's flat listing already holds its live sessions.
		const listed = key === state.activeWorkspaceKey ? state.sessions : view.sessions;
		if (listed.some((entry) => entry.path === path)) return view.label;
	}
	return undefined;
}

/**
 * Title of the session a settle event belongs to.
 *
 * The sidebar list wins over the snapshot's session name because renames keep
 * updating it while a session is in the background.
 */
function settledSessionTitle(state: PiStore, key: string | undefined, path: string | undefined): string {
	const { view, file: known } = settledSessionSource(state, key);
	const file = known ?? path;
	const listed = file ? state.sessions.find((entry) => entry.path === file) : undefined;
	const sessionName = listed?.name || view.session?.sessionName;
	const firstUserMessage = view.items.find((item) => item.kind === "user")?.text ?? "";
	return activeSessionTitle(
		{ sessionName, sessionFile: file },
		state.sessions,
		firstUserMessage,
		useUiStore.getState().locale,
	);
}
