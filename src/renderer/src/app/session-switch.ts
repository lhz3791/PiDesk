import { errorMessage } from "@shared/domain/errors";
import { harnessOfSession } from "@shared/domain/harness";
import type { PiStatusPayload } from "@shared/protocol/types";

import { getPathSnapshot } from "../features/chat/buffers";
import { t } from "../i18n";
import type { StoreApi } from "./store-api";
import { harnessCapabilities, unavailable } from "./session-harness";
import { reportOpenFailure } from "./session-failure";
import { commitOpen } from "./store-lifecycle";
import type { PiStore } from "./store-types";

export async function openWorkspaceSession({ get }: StoreApi, key: string, path: string): Promise<void> {
	const state = get();
	const view = state.workspaces[key];
	if (!view) return;
	const sameProject = key === state.activeWorkspaceKey;
	const owner = harnessOfSession({ path });
	if (unavailable(state, owner)) {
		if (!harnessCapabilities(owner, state.harnesses).dormantPreview) {
			state.pushNotice("info", t("harness.unavailable"));
			return;
		}
		if (!sameProject) await state.focusWorkspace(key);
		const latest = get();
		const list = key === latest.activeWorkspaceKey ? latest.sessions : (latest.workspaces[key]?.sessions ?? []);
		const entry = list.find((item) => item.path === path);
		if (entry) await latest.previewSession(entry, undefined, { readOnly: true });
		return;
	}
	if (sameProject) return state.switchSession(path);
	await state.switchSession(path, { cwd: view.cwd });
	// Show the live row even when the other project was left on its archive.
	if (get().activeWorkspaceKey === key && get().archiveOpen) get().closeArchive();
}

// Give the selection and the lightweight transcript surface one paint before
// mounting Markdown, even when the native bridge answers in the same turn.
function firstPaint(): Promise<void> | undefined {
	if (typeof document === "undefined" || document.hidden || typeof requestAnimationFrame !== "function") return;
	return new Promise((resolve) => {
		// A WebView hidden after the click can suspend its frame callbacks.
		const fallback = setTimeout(() => {
			cancelAnimationFrame(frame);
			resolve();
		}, 80);
		const frame = requestAnimationFrame(() => {
			clearTimeout(fallback);
			setTimeout(resolve, 0);
		});
	});
}

// Only an explicit writer conflict permits a preview. A busy turn or a
// missing session must keep its own error and never trigger a second open.
function previewLocked(api: StoreApi, path: string, cwd: string, message?: string) {
	if (
		harnessOfSession({ path }) !== "codex" ||
		!message ||
		!(/already has an active writer/i.test(message) || message === "Codex thread retained by PiDesk")
	)
		return;
	const state = api.get();
	const sessions =
		state.cwd === cwd ? state.sessions : Object.values(state.workspaces).find((view) => view?.cwd === cwd)?.sessions;
	const entry = sessions?.find((row) => row.path === path);
	if (!entry || typeof window.pi.readSessionMessages !== "function") return;
	api.set({
		opening: null,
		openingPreview: null,
		notices: state.notices.filter((notice) => notice.scope !== "sessionOpen"),
	});
	return state.previewSession(entry, undefined, { locked: true });
}

const inFlight = new Set<Promise<PiStatusPayload>>();

export function clearInFlightSwitches(): void {
	inFlight.clear();
}

export async function switchSavedSession(
	api: StoreApi,
	path: string,
	cwd: string,
	options: Parameters<PiStore["switchSession"]>[1],
	current: () => boolean,
): Promise<void> {
	const openingPreview = getPathSnapshot(path) ?? null;
	const paint = firstPaint();
	api.set({ opening: { path }, openingPreview: paint ? null : openingPreview });
	let settled = false;
	if (paint && openingPreview) {
		void paint.then(() => {
			if (!settled && current() && api.get().opening?.path === path) api.set({ openingPreview });
		});
	}
	const cachedPreview =
		openingPreview &&
		harnessCapabilities(harnessOfSession({ path }), api.get().harnesses).dormantPreview &&
		typeof window.pi.getMessagesPage === "function";
	// A quick A → B → A immediately shows A again. Its native key may still
	// be moving to B, so let that handoff finish before asking for A.
	if (path === api.get().activePath && inFlight.size) {
		await Promise.allSettled(inFlight);
		if (!current()) return;
	}
	let answer: PiStatusPayload;
	let request: Promise<PiStatusPayload> | undefined;
	try {
		request = cachedPreview ? window.pi.switchSession(path, cwd, true) : window.pi.switchSession(path, cwd);
		inFlight.add(request);
		answer = await request;
	} catch (error) {
		if (!current()) return;
		const preview = previewLocked(api, path, cwd, errorMessage(error));
		if (preview) return preview;
		// A click that fails silently looks like a dead UI, so always surface it.
		reportOpenFailure(api, cwd, { message: t("store.openFailed"), stderr: errorMessage(error) }, path);
		return;
	} finally {
		settled = true;
		if (request) inFlight.delete(request);
	}
	if (paint) await paint;
	if (!current()) return;
	if (answer.status === "error") {
		const preview = previewLocked(api, path, cwd, answer.message ?? answer.stderr);
		if (preview) return preview;
	}
	// `focus` answers with the folder its process really runs in, which is the
	// one the view has to adopt when a pane of another project is promoted.
	const target = answer.cwd ?? cwd;
	await commitOpen(api, answer, {
		cwd: target,
		workspaceChanged: target !== api.get().cwd,
		requestedPath: path,
		fromSplit: options?.fromSplit,
		closeActive: options?.closeActive,
	});
}
