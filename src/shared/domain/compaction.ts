/**
 * How a manual compaction ended.
 *
 * pi answers a refused `compact` with a plain sentence ("Nothing to compact
 * (session too small)"), which is neither something the user did wrong nor a
 * string we can print in a translated toast. The backend turns that message
 * into one of these codes so the renderer picks the wording and the user never
 * sees the raw exception.
 */
type CompactionProblem = "too-small" | "already-compacted" | "cancelled" | "failed";

export type CompactOutcome = { ok: true } | { ok: false; problem: CompactionProblem; detail?: string };

/**
 * pi sends a formatted message instead of an error code, so the only stable signal
 * is the sentence. Matching is case-insensitive on a distinctive fragment because
 * the surrounding wording changes between pi releases.
 */
const REFUSALS: ReadonlyArray<[needle: string, problem: CompactionProblem]> = [
	["session too small", "too-small"],
	["nothing to compact", "too-small"],
	["already compacted", "already-compacted"],
	["compaction cancelled", "cancelled"],
];

export function classifyCompactionFailure(message: string): CompactOutcome {
	const text = message.toLowerCase();
	for (const [needle, problem] of REFUSALS) {
		if (text.includes(needle)) return { ok: false, problem };
	}
	// Anything else is a real failure (API error, missing model, killed process), so
	// keep the message as the detail: it is the only diagnosis the user has.
	return { ok: false, problem: "failed", detail: message };
}
