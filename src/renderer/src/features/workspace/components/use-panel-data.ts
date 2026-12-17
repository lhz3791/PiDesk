import { startTransition, useEffect, useState, type RefObject } from "react";

/** Reads can finish during a tab switch. Keep the last snapshot visible until
 * the underline settles, then allow input to interrupt the new tree render. */
export function usePanelData<T>(value: T, indicator?: RefObject<HTMLElement | null>): T {
	const [shown, setShown] = useState(value);
	useEffect(() => {
		if (shown === value) return;
		let cancelled = false;
		const publish = async () => {
			while (!cancelled) {
				const motion = indicator?.current?.getAnimations().find((animation) => animation.playState === "running");
				if (!motion) break;
				// Reversing direction cancels the previous transition.
				await motion.finished.catch(() => undefined);
			}
			if (!cancelled) startTransition(() => setShown(value));
		};
		void publish();
		return () => {
			cancelled = true;
		};
	}, [value, shown, indicator]);
	return shown;
}
