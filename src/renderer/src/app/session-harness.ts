import {
	DEFAULT_ACP_CAPABILITIES,
	DEFAULT_PI_CAPABILITIES,
	harnessDisplayName,
	harnessOfSession,
	type HarnessId,
	type HarnessInfo,
} from "@shared/domain/harness";
import { isPiMissingError } from "@shared/domain/runtime";
import type { BootstrapPayload, PiStatusPayload, StartupSession } from "@shared/protocol/types";

import { useUiStore } from "./settings-store";
import type { PiStore } from "./store-types";

export function defaultHarness(bootstrap?: BootstrapPayload): HarnessId {
	const ui = useUiStore.getState();
	return (ui.loaded || ui.dirty ? ui.defaultHarness : bootstrap?.defaultHarness) ?? ui.defaultHarness ?? "pi";
}

export function sessionHarness(
	view: Pick<PiStatusPayload, "sessionPath" | "harnessId">,
	fallback: HarnessId,
): HarnessId {
	return view.harnessId ?? (view.sessionPath ? harnessOfSession({ path: view.sessionPath }) : fallback);
}

export function harnessCapabilities(id: HarnessId, harnesses: HarnessInfo[]) {
	return (
		harnesses.find((h) => h.id === id)?.capabilities ??
		(id === "pi" ? DEFAULT_PI_CAPABILITIES : DEFAULT_ACP_CAPABILITIES)
	);
}

export function needsSetup(bootstrap: BootstrapPayload, id: HarnessId): boolean {
	const info = bootstrap.harnesses?.find((h) => h.id === id);
	// Older bootstrap payloads only report the status of the Pi installation.
	return info ? !info.available : id === "pi" && !!bootstrap.runtimeMissing;
}

export function unavailable(state: PiStore, id: HarnessId): boolean {
	if (id === state.activeHarness && (state.runtimeMissing || state.status === "ready")) return state.runtimeMissing;
	const info = state.harnesses.find((h) => h.id === id);
	return info ? !info.available : !!state.bootstrap && needsSetup(state.bootstrap, id);
}

export function missingCli(message: string | undefined, id: HarnessId): boolean {
	if (!message) return false;
	if (id === "pi") return isPiMissingError(message);
	const name = harnessDisplayName(id).replace(/ CLI$/, "");
	return (
		message.includes(name + " CLI is not installed on this machine") ||
		message.includes(name + " desktop GUI binary was found, but its CLI is missing")
	);
}

export function canArchive(state: PiStore, path: string): boolean {
	const id = harnessOfSession({ path });
	return harnessCapabilities(id, state.harnesses).archive;
}

export function canQuickCommit(state: PiStore): boolean {
	return Boolean(
		state.activeSessionKey &&
		state.status === "ready" &&
		!state.opening &&
		!state.runtimeMissing &&
		state.activeCapabilities.quickCommit &&
		state.session?.model?.id &&
		state.session.model.provider,
	);
}

/** A reload can reuse the existing native view without switching the shared agent. */
function startupTarget(bootstrap: BootstrapPayload): PiStatusPayload | StartupSession | undefined {
	const { activeView, startupSession, runningSessions } = bootstrap;
	const view = activeView?.sessionKey && activeView.status !== "error" ? activeView : undefined;
	if (startupSession) return view?.sessionPath === startupSession.sessionPath ? view : startupSession;
	if (startupSession === null) return undefined;

	// Older hosts either supply only the shared view or identify runs by path.
	if (!runningSessions || view?.state?.isStreaming || view?.state?.isCompacting) return view;
	if (view?.sessionPath && runningSessions.includes(view.sessionPath)) return view;
	const row = bootstrap.sessions.find((entry) => runningSessions.includes(entry.path));
	return row && { cwd: bootstrap.cwd, sessionPath: row.path };
}

export function startupState(bootstrap: BootstrapPayload) {
	const target = startupTarget(bootstrap);
	const preferred = bootstrap.defaultHarness ?? defaultHarness();
	const activeHarness = target ? sessionHarness(target, preferred) : preferred;
	const harnesses = bootstrap.harnesses ?? [];
	return { target, harnesses, activeHarness, activeCapabilities: harnessCapabilities(activeHarness, harnesses) };
}

export function openingHarness({ opening }: Pick<PiStore, "opening">) {
	return opening?.path ? harnessOfSession({ path: opening.path }) : opening?.harnessId;
}

export function targetHarness(state: PiStore): HarnessId {
	return openingHarness(state) ?? state.activeHarness;
}

/** The initial store defaults are placeholders until the host identifies the session. */
export function visibleHarnessName(state: PiStore) {
	const target = openingHarness(state);
	if (!target && !state.bootstrap && !state.activeSessionKey && state.status === "starting") return undefined;
	return harnessDisplayName(target ?? state.activeHarness, state.harnesses);
}

// A locked conversation occupies the selected column without taking ownership
// of the writable session or its draft.
export function readOnlySession(state: PiStore) {
	return !state.opening?.path && state.sessionPreview?.locked ? state.sessionPreview : undefined;
}
