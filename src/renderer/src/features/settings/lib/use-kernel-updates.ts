import { useEffect, useRef, useState } from "react";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { kernelsIdle } from "./kernel-idle";
import { KernelUpdates, type KernelState } from "./kernel-updates";

export function useKernelUpdates(open: boolean) {
	const cwd = usePiStore((s) => s.cwd);
	const loaded = useUiStore((s) => s.loaded);
	const auto = useUiStore((s) => s.autoUpdateKernels === true);
	const [snapshot, setSnapshot] = useState<KernelState>();
	const [manager] = useState(
		() =>
			new KernelUpdates(
				() => window.pi,
				(state) => {
					setSnapshot(state);
					if (state.installed.length && !state.installing && !state.checking) {
						usePiStore.setState(({ harnesses }) => ({
							harnesses: harnesses.map((item) => {
								const updated = state.rows.find((row) => row.id === item.id && state.installed.includes(row.id));
								return updated ? { ...item, version: updated.current } : item;
							}),
						}));
					}
				},
			),
	);
	const state = snapshot ?? manager.state;
	const watchIdle = loaded && (auto || state.waiting.length > 0);
	const idle = usePiStore((s) => watchIdle && kernelsIdle(s));
	const previousIdle = useRef<boolean | undefined>(undefined);
	useEffect(() => {
		if (open && cwd) void manager.opened();
	}, [manager, open, cwd]);
	useEffect(() => {
		if (!auto) manager.cancel(true);
	}, [manager, auto]);
	useEffect(() => {
		if (!watchIdle) {
			previousIdle.current = undefined;
			return;
		}
		const finished = previousIdle.current === false;
		previousIdle.current = idle;
		if (!idle) return;
		// Retry deferred installs on the next idle transition, never by polling.
		const opportunity = () => {
			if (!kernelsIdle(usePiStore.getState())) return;
			void manager.idle(useUiStore.getState().autoUpdateKernels === true);
		};
		if (finished) opportunity();
		window.addEventListener("blur", opportunity);
		return () => window.removeEventListener("blur", opportunity);
	}, [manager, watchIdle, idle]);
	return { manager, state, auto };
}
