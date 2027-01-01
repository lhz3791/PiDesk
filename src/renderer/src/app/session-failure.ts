import type { PiStatusPayload } from "@shared/protocol/types";
import { presentError, requiresLogin } from "../shared/lib/error-display";
import { missingCli, sessionHarness, targetHarness } from "./session-harness";
import type { StoreApi } from "./store-api";
import type { PiStore } from "./store-types";

/** Store patch for a missing default CLI. */
export function missingRuntimePatch(checked = false): Partial<PiStore> {
	return {
		status: "error",
		statusMessage: undefined,
		statusStderr: undefined,
		runtimeMissing: true,
		kernelAuth: undefined,
		checkingRuntime: false,
		runtimeCheckFailed: checked,
		dormant: false,
		opening: null,
		openingPreview: null,
		trustNotice: null,
	};
}

type OpenFailure = Partial<PiStatusPayload>;

/** A failed open never took native ownership. Keep any live conversation behind the login form. */
export function requestLogin(api: StoreApi, cwd: string, failure: OpenFailure, path?: string) {
	if (!requiresLogin(failure.message) && !requiresLogin(failure.stderr)) return false;
	const state = api.get();
	const id = sessionHarness(failure, targetHarness(state));
	if (id !== "grok" && id !== "pi" && id !== "opencode" && id !== "codex") return false;
	api.set({
		...(!state.activeSessionKey ? missingRuntimePatch() : {}),
		kernelAuth: { id, cwd, path },
		opening: null,
		openingPreview: null,
		notices: state.notices.filter((notice) => notice.scope !== "sessionOpen"),
	});
	return true;
}

export function reportOpenFailure(api: StoreApi, cwd: string, failure: OpenFailure, path?: string): void {
	const state = api.get();
	const id = sessionHarness(failure, targetHarness(state));
	if (failure.status && missingCli(failure.message, id)) {
		api.set(missingRuntimePatch(state.checkingRuntime));
		return;
	}
	if (requestLogin(api, cwd, failure, path)) return;
	const presented = presentError(failure.message, failure.stderr, id);
	// A rejected switch has no status payload and leaves the current process running.
	api.set({
		...(failure.status && presented && !(state.kernelAuth && state.activeSessionKey)
			? {
					status: failure.status,
					statusMessage: presented.message,
					statusStderr: presented.detail,
					checkingRuntime: false,
					runtimeCheckFailed: false,
				}
			: {}),
		opening: null,
		openingPreview: null,
	});
	if (presented) state.pushNotice("error", presented.message, presented.detail, "sessionOpen");
}
