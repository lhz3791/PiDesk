import { errorMessage } from "@shared/domain/errors";

/**
 * Last-ditch error capture on the renderer side: failures that no `catch`
 * reached (store actions are invoked with `void`, a stray promise in a key
 * handler) would otherwise be invisible after the window closes. Everything
 * lands in the main process's on-disk log over `app:renderer-error`; a page
 * served by the gateway reports over the socket, so a phone's crashes are
 * logged on the desktop too.
 */

/**
 * Minimum gap between two reports: a stuck invoke that rejects in a loop would
 * otherwise spin both the IPC and the log file. The first error of a burst is
 * the informative one; the rest are repeats.
 */
const MIN_REPORT_GAP_MS = 250;

/** Pure, so the throttle rule is testable without a window or a clock. */
export function reportAllowed(lastReportAt: number, now: number): boolean {
	return now - lastReportAt >= MIN_REPORT_GAP_MS;
}

let lastReportAt = Number.NEGATIVE_INFINITY;

/** Forwards one failure to the main process's log; never throws. */
export function reportRendererError(message: string, stack?: string): void {
	const now = Date.now();
	if (!reportAllowed(lastReportAt, now)) return;
	lastReportAt = now;
	try {
		window.pi?.reportRendererError(message, stack);
	} catch {
		// Reporting must stay quieter than the failure it describes.
	}
}

/**
 * Installs the window-level handlers for the whole session; the React crash
 * boundary reports through `reportRendererError` directly. Called once from
 * `boot`, like the other session-long installs.
 */
export function installErrorReporting(target: Pick<Window, "addEventListener"> = window): void {
	target.addEventListener("error", (event) => {
		// `error` also fires for asset load failures, which carry no Error object
		// and only a tag name; a message with no detail is still worth one line.
		const error = event.error instanceof Error ? event.error : undefined;
		reportRendererError(error?.message ?? event.message ?? "unknown window error", error?.stack);
	});
	target.addEventListener("unhandledrejection", (event) => {
		const reason: unknown = event.reason;
		reportRendererError(errorMessage(reason), reason instanceof Error ? reason.stack : undefined);
	});
}
