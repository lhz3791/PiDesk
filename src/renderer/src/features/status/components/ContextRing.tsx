import { contextArcPath } from "../lib/context";

/**
 * Context gauge for the compact button: an arc that starts at twelve o'clock and
 * sweeps clockwise by the used percentage. The geometry lives in
 * `contextArcPath`, so the button only supplies the number.
 */
export function ContextRing({ percent }: { percent: number | null }) {
	return (
		<svg
			className="compact-ring"
			viewBox="0 0 16 16"
			// After compaction pi reports no context size until the next reply, so an
			// empty solid ring would read as 0% used. The dashed track says "unknown".
			data-state={percent === null ? "unknown" : undefined}
			aria-hidden="true"
			focusable="false"
		>
			<circle className="compact-ring-track" cx="8" cy="8" r="6.4" />
			<path className="compact-ring-fill" d={contextArcPath(percent)} />
		</svg>
	);
}
