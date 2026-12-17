import type { PiStore } from "./store-types";

/** The two store operations a feature action module needs. */
export interface StoreApi {
	get: () => PiStore;
	set: (partial: Partial<PiStore> | ((state: PiStore) => Partial<PiStore>)) => void;
}
