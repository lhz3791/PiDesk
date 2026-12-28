import type { PiStore } from "../../../app/store-types";

const LAST_CHECK = "pidesk.kernel.lastAutoCheck";
const MIN_GAP = 12 * 60 * 60 * 1000;

export function kernelsIdle(s: PiStore) {
	if (!s.cwd || s.runtimeMissing) return false;
	if (!s.dormant && s.status !== "ready") return false;
	return sessionsIdle(s);
}

// Restarting the desktop must also work without a configured CLI.
export function sessionsIdle(s: PiStore) {
	if (s.addingKernel || s.checkingRuntime || s.opening || s.gitCommitting) return false;
	if (s.streaming || s.session?.isStreaming || s.session?.isCompacting || s.session?.pendingMessageCount) return false;
	if (s.queue.steering.length || s.queue.followUp.length || s.pendingUi.length || s.autoContinue) return false;
	const last = s.items.at(-1);
	if (last?.kind === "user" && last.streaming) return false;
	return (
		!Object.values(s.runningSessions).some(Boolean) &&
		!s.extraPanes.some(
			({ view }) =>
				view.streaming || view.session?.isStreaming || view.session?.isCompacting || view.session?.pendingMessageCount,
		)
	);
}

/** Only called on an idle opportunity. Claim the gap before I/O so even
 * failed probes are rate-limited across window reloads. */
export function createIdleProbe() {
	let previous = 0;
	return () => {
		const now = Date.now();
		try {
			const saved = Number(localStorage.getItem(LAST_CHECK));
			if (saved > previous && saved <= now) previous = saved;
		} catch {
			// Storage can be disabled. Keep the same limit for this window.
		}
		if (previous && now - previous < MIN_GAP) return false;
		if (Math.random() >= 0.25) return false;
		previous = now;
		try {
			localStorage.setItem(LAST_CHECK, String(now));
		} catch {
			// The in-memory claim still holds.
		}
		return true;
	};
}
