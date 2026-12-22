import type { StreamingState } from "./transcript";

export type PaintMode = "reading" | "background" | "large" | "normal";

/** Costs scale with both the live document and the physical pixels composited.
 * Only change the intermediate cadence; the first token and final row bypass it. */
export function paintInterval(mode: PaintMode, chars: number) {
	if (mode === "reading") return 500;
	if (mode === "background") return 300;
	if (chars >= 16_384) return 200;
	if (chars >= 4096) return 150;
	return mode === "large" ? 125 : 100;
}

/** The store still counts every argument byte for throughput. Until pi sends
 * the actual arguments, only the tool's id and name can change its chip. */
function sameDisplay(a: StreamingState, b: StreamingState): boolean {
	if (a.order !== b.order || a.text !== b.text || a.thinking !== b.thinking || a.streamError !== b.streamError)
		return false;
	if (a.toolCalls === b.toolCalls) return true;
	const keys = Object.keys(a.toolCalls);
	return (
		keys.length === Object.keys(b.toolCalls).length &&
		keys.every((key) => {
			const old = a.toolCalls[Number(key)];
			const next = b.toolCalls[Number(key)];
			return old && next && old.id === next.id && old.name === next.name;
		})
	);
}

/** One trailing paint for the entire live row. Do not reset its deadline on
 * every token: a continuous stream must still make progress. */
export function streamPreview(publish: (value: StreamingState | null) => void) {
	let painted: StreamingState | null = null;
	let latest: StreamingState | null = null;
	let last = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let hidden = false;
	let mode: PaintMode = "normal";
	function cancel() {
		clearTimeout(timer);
		timer = undefined;
	}
	function paint() {
		cancel();
		if (painted === latest) return;
		if (painted && latest && painted.itemId === latest.itemId && sameDisplay(painted, latest)) return;
		painted = latest;
		last = Date.now();
		publish(painted);
	}
	function update(value: StreamingState | null) {
		latest = value;
		if (!value) return paint();
		if (hidden) return;
		if (
			!painted ||
			painted.itemId !== value.itemId ||
			value.streamError ||
			(!painted.text && value.text) ||
			(!painted.thinking && value.thinking)
		)
			return paint();
		if (timer !== undefined) return;
		if (sameDisplay(painted, value)) return;
		const wait = last + paintInterval(mode, value.text.length + value.thinking.length) - Date.now();
		if (wait <= 0) paint();
		else timer = setTimeout(paint, wait);
	}
	function visibility(isHidden: boolean) {
		hidden = isHidden;
		if (hidden) cancel();
		else paint();
	}
	function cadence(next: PaintMode) {
		if (next === mode) return;
		const resume = (mode === "reading" || mode === "background") && (next === "normal" || next === "large");
		mode = next;
		cancel();
		if (hidden) return;
		if (resume) paint();
		else if (latest !== painted) update(latest);
	}
	return { update, visibility, cadence, cancel };
}
