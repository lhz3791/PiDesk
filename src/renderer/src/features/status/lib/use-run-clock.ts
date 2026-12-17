import { useEffect, useState } from "react";

import { runElapsedMs } from "../../chat";

/**
 * Run time and time to first token share a local tick. During a silent tool
 * call each independent DOM update costs WebKitGTK a composite. Sample once
 * per second while visible; the final measurements use event times, not ticks.
 */
export function useRunClock(startedAt?: number, settledAt?: number, waitingSince?: number) {
	const [now, setNow] = useState(() => Date.now());
	const running = startedAt !== undefined && settledAt === undefined;
	const active = running || waitingSince !== undefined;

	useEffect(() => {
		if (!active) return;
		let timer: number | undefined;
		const tick = () => setNow(Date.now());
		const sync = () => {
			window.clearInterval(timer);
			if (document.hidden) return;
			tick();
			timer = window.setInterval(tick, 1000);
		};
		const frame = requestAnimationFrame(sync);
		document.addEventListener("visibilitychange", sync);
		return () => {
			cancelAnimationFrame(frame);
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", sync);
		};
	}, [active]);

	return {
		runElapsed: runElapsedMs(startedAt, settledAt, now),
		waitElapsed: waitingSince === undefined ? undefined : Math.max(0, now - waitingSince),
	};
}
