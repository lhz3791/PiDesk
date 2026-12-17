/**
 * Context-window pressure for the compact button.
 *
 * The ring shows the same number the status bar used to print as `ctx 49k/256k ·
 * 19%`, but on the control that acts on it. Colour is reserved for the states worth
 * acting on: an accent-coloured ring at 5% would compete with the warnings that
 * matter, and a session that is still filling up needs no attention yet.
 */
type ContextPressure = "warn" | "danger";

/**
 * 70% is where a long session has to start leaving room for the next turn, and 90%
 * is close enough to pi's automatic compaction that the user should see it coming.
 */
export function contextTone(percent: number | null): ContextPressure | undefined {
	if (percent === null || !Number.isFinite(percent)) return undefined;
	if (percent >= 90) return "danger";
	if (percent >= 70) return "warn";
	return undefined;
}

/**
 * Compact token counts for the button tooltip and the old status-bar text: `820`,
 * `49k`, `256k`, `1.0M`. Rounded, because the exact count changes on every turn
 * and the reader only needs the order of magnitude.
 */
export function formatContextTokens(tokens: number): string {
	if (!Number.isFinite(tokens) || tokens <= 0) return "0";
	if (tokens < 1000) return String(Math.round(tokens));
	if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
	return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/** Ring geometry in the 16×16 viewBox the compact button draws in. */
const RING_CENTER = 8;
const RING_RADIUS = 6.4;

/** Point on the ring, clockwise from twelve o'clock. */
function ringPoint(degrees: number): [number, number] {
	const radians = ((degrees - 90) * Math.PI) / 180;
	const round = (value: number) => Math.round(value * 100) / 100;
	return [round(RING_CENTER + RING_RADIUS * Math.cos(radians)), round(RING_CENTER + RING_RADIUS * Math.sin(radians))];
}

/**
 * SVG path for the used share of the ring, starting at twelve o'clock.
 *
 * Drawn as a real arc rather than a dashed `<circle>` with `pathLength`: on the
 * Chromium that ships with the app, a dash pattern on a 14 px circle painted a
 * hook that left the track, while the same markup renders correctly in other
 * builds. An arc command has no dash lengths to get wrong and is exact at any
 * size; a full ring needs two halves because one arc command cannot close.
 */
export function contextArcPath(percent: number | null): string {
	if (percent === null || !Number.isFinite(percent) || percent <= 0) return "";
	const [startX, startY] = ringPoint(0);
	const sweep = (Math.min(percent, 100) / 100) * 360;
	if (sweep >= 359.5) {
		const [middleX, middleY] = ringPoint(180);
		return `M ${startX} ${startY} A ${RING_RADIUS} ${RING_RADIUS} 0 0 1 ${middleX} ${middleY} A ${RING_RADIUS} ${RING_RADIUS} 0 0 1 ${startX} ${startY}`;
	}
	const [endX, endY] = ringPoint(sweep);
	const largeArc = sweep > 180 ? 1 : 0;
	return `M ${startX} ${startY} A ${RING_RADIUS} ${RING_RADIUS} 0 ${largeArc} 1 ${endX} ${endY}`;
}
