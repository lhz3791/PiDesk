import type { KernelId, KernelUpdate, PiBridge } from "@shared/protocol/types";

import { createIdleProbe } from "./kernel-idle";

export interface KernelState {
	rows: KernelUpdate[];
	checking: boolean;
	checkFailed: boolean;
	installing?: KernelId;
	waiting: KernelId[];
	failed: KernelId[];
	installed: KernelId[];
}

export function canInstall(row: KernelUpdate, automatic = false) {
	return row.status === "available" && row.method !== "external" && (!automatic || row.automatic);
}

type Bridge = Pick<PiBridge, "checkKernelUpdates" | "installKernelUpdate">;

/** One queue survives closing the dialog. A busy reply defers the remaining batch,
 * while a failed installation must not keep the next CLI from updating. */
export class KernelUpdates {
	state: KernelState = { rows: [], checking: false, checkFailed: false, waiting: [], failed: [], installed: [] };
	private automatic = false;
	private autoAfterCheck = false;
	private running = false;
	private readonly takeProbe = createIdleProbe();
	private lastCheck?: number;

	constructor(
		private readonly bridge: () => Bridge,
		private readonly changed: (state: KernelState) => void,
	) {}

	private patch(delta: Partial<KernelState>) {
		this.state = { ...this.state, ...delta };
		this.changed(this.state);
	}

	added(kernel: KernelUpdate) {
		this.patch({ rows: this.state.rows.map((row) => (row.id === kernel.id ? kernel : row)) });
	}

	// Reopening the manager should not repeatedly query every registry.
	private recentlyChecked() {
		return this.lastCheck !== undefined && Date.now() - this.lastCheck < 5 * 60 * 1000;
	}

	async opened() {
		if (!this.state.installed.length && !this.recentlyChecked()) await this.check(false);
	}

	async idle(auto: boolean) {
		if (this.running) return;
		if (this.state.waiting.length) {
			if (!this.automatic || auto) await this.retry();
			return;
		}
		if (auto && !this.recentlyChecked() && this.takeProbe()) await this.check(true);
	}

	async check(auto: boolean) {
		if (this.state.checking && auto) this.autoAfterCheck = true;
		if (this.running || this.state.waiting.length) return;
		this.lastCheck = Date.now();
		this.autoAfterCheck = auto;
		this.running = true;
		this.patch({ checking: true, checkFailed: false });
		try {
			this.patch({ rows: await this.bridge().checkKernelUpdates(), failed: [], installed: [] });
		} catch {
			this.patch({ checkFailed: true, rows: [] });
		} finally {
			this.running = false;
			this.patch({ checking: false });
		}
		if (this.autoAfterCheck) await this.install(undefined, true);
	}

	cancel(automaticOnly = false) {
		this.autoAfterCheck = false;
		if (!automaticOnly || this.automatic) this.patch({ waiting: [] });
	}

	async install(id?: KernelId, automatic = false) {
		if (this.running || this.state.waiting.length) return;
		this.automatic = automatic;
		const waiting = this.state.rows
			.filter((row) => (!id || row.id === id) && canInstall(row, automatic))
			.map((row) => row.id);
		if (!waiting.length) return;
		this.patch({ waiting, failed: this.state.failed.filter((key) => !waiting.includes(key)) });
		await this.retry();
	}

	async retry() {
		if (this.running) return;
		this.running = true;
		try {
			while (this.state.waiting.length) {
				const id = this.state.waiting[0]!;
				this.patch({ installing: id });
				try {
					const result = await this.bridge().installKernelUpdate(id, this.automatic);
					if (result.status === "busy") break;
					if (result.status === "installed")
						this.patch({
							rows: this.state.rows.map((row) => (row.id === id ? result.kernel : row)),
							installed: [...this.state.installed, id],
						});
				} catch {
					this.patch({ failed: [...this.state.failed, id] });
				}
				this.patch({ waiting: this.state.waiting.slice(1) });
			}
		} finally {
			this.running = false;
			this.patch({ installing: undefined });
		}
	}
}
