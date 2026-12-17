import type { PiBridge } from "@shared/protocol/types";

declare global {
	interface Window {
		pi: PiBridge;
	}
}

export {};
