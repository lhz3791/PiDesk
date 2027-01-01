import type { HarnessInfo, KernelId, KernelUpdate } from "@shared/protocol/types";
import type { StoreApi } from "../../app/store-api";
import { invalidateDetailsCache } from "../../app/details-cache";
import { useUiStore } from "../../app/settings-store";
import { t } from "../../i18n";

export function createKernelSetupActions({ get, set }: StoreApi) {
	function detected(harnesses: HarnessInfo[]) {
		const bootstrap = get().bootstrap;
		set({
			harnesses,
			runtimeCheckFailed: false,
			kernelAddError: undefined,
			...(bootstrap
				? {
						bootstrap: {
							...bootstrap,
							harnesses,
							// The legacy field only describes Pi. Other kernels use the registry.
							runtimeMissing: harnesses.find((h) => h.id === "pi")?.available === false,
						},
					}
				: {}),
		});
	}
	return {
		refreshingHarnesses: false,
		async refreshMissingHarnesses() {
			const { harnesses, addingKernel, checkingRuntime, refreshingHarnesses } = get();
			if (addingKernel || checkingRuntime || refreshingHarnesses || !window.pi.listHarnesses) return;
			if (harnesses.every((item) => item.available)) return;

			// Opening the switcher must never start a session, even on older bridges.
			set({ refreshingHarnesses: true });
			try {
				const rows = await window.pi.listHarnesses();
				// A newer bootstrap or an explicit install takes precedence over this probe.
				if (get().harnesses !== harnesses || get().addingKernel || get().checkingRuntime) return;
				const next = harnesses.map((item) =>
					item.available ? item : (rows.find((row) => row.id === item.id && row.available) ?? item),
				);
				if (next.some((item, index) => item !== harnesses[index])) detected(next);
			} catch {
				// Keep the last known choices and retry the next time the menu opens.
			} finally {
				set({ refreshingHarnesses: false });
			}
		},
		async applyModelProviders(): Promise<void> {
			const state = get();
			invalidateDetailsCache(state.activeHarness);
			if (state.runtimeMissing) {
				state.pushNotice("info", t("provider.savedOffline"));
				return;
			}
			if (state.opening || state.session?.isStreaming || Object.values(state.runningSessions).some(Boolean)) {
				state.pushNotice("warning", t("provider.applyBusy"));
				return;
			}
			await state.start({ cwd: state.cwd, sessionPath: state.activePath, restart: true });
		},
		async addKernel(id: KernelId): Promise<KernelUpdate | undefined> {
			if (get().addingKernel || get().checkingRuntime) return;
			set({ addingKernel: id, kernelAddError: undefined, runtimeCheckFailed: false });
			try {
				const result = await window.pi.addKernel(id);
				if (result.status === "failed") {
					set({ kernelAddError: { id, reason: result.reason } });
					return;
				}
				const rows = get().harnesses;
				detected(
					rows.some((row) => row.id === id)
						? rows.map((row) => (row.id === id ? result.harness : row))
						: [...rows, result.harness],
				);
				return result.kernel;
			} catch {
				set({ kernelAddError: { id, reason: "failed" } });
			} finally {
				set({ addingKernel: undefined });
			}
		},
		async retryRuntime() {
			if (get().addingKernel || get().checkingRuntime || !get().cwd) return false;
			set({ checkingRuntime: true, runtimeCheckFailed: false });
			try {
				if (window.pi.listHarnesses) {
					const harnesses = await window.pi.listHarnesses();
					detected(harnesses);
					const found = harnesses.some((h) => h.available);
					set({ runtimeCheckFailed: !found });
					return found;
				}
				// Older bridges only know how to re-probe pi through start.
				await get().start({ cwd: get().cwd, sessionPath: get().activePath });
				const ok = !get().runtimeMissing && get().status !== "error";
				if (ok) get().pushNotice("success", t("setup.detected"));
				return ok;
			} catch {
				set({ runtimeCheckFailed: true });
				return false;
			} finally {
				set({ checkingRuntime: false });
			}
		},
		showCodexLogin() {
			const { activeHarness, activeSessionKey, cwd, session, opening } = get();
			if (opening || activeHarness !== "codex" || !activeSessionKey || !session?.loginRequired) return;
			set({ kernelAuth: { id: "codex", cwd, sessionKey: activeSessionKey } });
		},
		dismissKernelAuth() {
			set({ kernelAuth: undefined });
		},
		async startKernel(id: KernelId) {
			if (!get().cwd || get().addingKernel || get().checkingRuntime) return false;
			const { kernelAuth, activeSessionKey } = get();
			// Reload only the history reader that requested login. Its draft stays
			// mounted, and a retry never submits the user's message automatically.
			if (kernelAuth?.id === id && kernelAuth.sessionKey) {
				if (activeSessionKey !== kernelAuth.sessionKey) return false;
				await get().restartAgent();
				const state = get();
				if (state.kernelAuth !== kernelAuth || state.activeSessionKey !== activeSessionKey || state.status !== "ready")
					return false;
				if (state.session?.loginRequired) {
					set({ kernelAuth: { ...kernelAuth } });
					return false;
				}
				set({ kernelAuth: undefined });
				return true;
			}
			// Retrying a switch must not change the user's preferred CLI or discard the requested history.
			if (kernelAuth?.id === id && (activeSessionKey || kernelAuth.path)) {
				const { cwd, path } = kernelAuth;
				if (path && path === get().activePath) await get().start({ cwd, sessionPath: path });
				else if (path) await get().switchSession(path, { cwd });
				else await get().newSession({ cwd, force: true, harnessId: id });
				return !get().kernelAuth && get().activeHarness === id && get().status === "ready";
			}
			await get().start({ cwd: kernelAuth?.id === id ? kernelAuth.cwd : get().cwd, harnessId: id });
			if (get().status === "error" || get().runtimeMissing || get().activeHarness !== id) return false;
			const ui = useUiStore.getState();
			if (ui.defaultHarness !== id)
				await ui.setDefaultHarness(id).catch(() => get().pushNotice("warning", t("setup.defaultFailed")));
			return true;
		},
	};
}
