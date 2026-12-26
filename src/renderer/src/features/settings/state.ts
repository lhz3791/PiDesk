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
		async startKernel(id: KernelId) {
			if (!get().cwd || get().addingKernel || get().checkingRuntime) return false;
			await get().start({ cwd: get().cwd, harnessId: id });
			if (get().status === "error" || get().runtimeMissing || get().activeHarness !== id) return false;
			const ui = useUiStore.getState();
			if (ui.defaultHarness !== id)
				await ui.setDefaultHarness(id).catch(() => get().pushNotice("warning", t("setup.defaultFailed")));
			return true;
		},
	};
}
