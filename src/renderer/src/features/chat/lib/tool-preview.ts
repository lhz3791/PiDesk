/**
 * Collapsed tool-output previews.
 *
 * pi's TUI never hides a tool result completely: collapsed blocks show the call
 * summary plus a bounded preview (a few lines for shell output, more for file
 * listings) and a hint for how much is left. The desktop transcript mirrors
 * those preview sizes so the collapsed view carries the same information.
 */

interface PreviewConfig {
	lines: number;
	/** Keep the beginning (head) or the end (tail) of the output. */
	keep: "head" | "tail";
}

/** Per-tool preview sizes, mirroring pi's built-in renderers (pi 1.4.0). */
const PREVIEWS: Record<string, PreviewConfig> = {
	bash: { lines: 5, keep: "tail" },
	powershell: { lines: 5, keep: "tail" },
	shell: { lines: 5, keep: "tail" },
	run_terminal_command: { lines: 5, keep: "tail" },
	run_terminal_cmd: { lines: 5, keep: "tail" },
	read: { lines: 10, keep: "head" },
	read_file: { lines: 10, keep: "head" },
	write: { lines: 10, keep: "head" },
	search_replace: { lines: 10, keep: "head" },
	grep: { lines: 15, keep: "head" },
	find: { lines: 20, keep: "head" },
	glob: { lines: 20, keep: "head" },
	ls: { lines: 20, keep: "head" },
	list_dir: { lines: 20, keep: "head" },
};

/** Fallback for tools without a specific renderer in pi. */
export const DEFAULT_PREVIEW_LINES = 10;

interface ToolPreview {
	/** Lines still visible in the collapsed block. */
	text: string;
	/** Number of lines hidden by the preview; 0 when everything fits. */
	hiddenLines: number;
	/** Whether the hidden lines sit before or after the preview. */
	position: "before" | "after";
}

/**
 * The unified patch of an `edit` result, which pi delivers as
 * `details: { diff, patch, … }`. The plain text answer only says how many
 * blocks were replaced, so the patch is what makes the change readable.
 */
export function diffPatchFromDetails(details: unknown): string | undefined {
	if (!details || typeof details !== "object") return undefined;
	const patch = (details as { patch?: unknown }).patch;
	return typeof patch === "string" && patch.trim() ? patch : undefined;
}

export function previewConfigFor(toolName: string): PreviewConfig {
	return PREVIEWS[toolName.toLowerCase()] ?? { lines: DEFAULT_PREVIEW_LINES, keep: "head" };
}

/**
 * Bounded preview of a tool result. Returns `undefined` when there is nothing
 * to show, so an empty result keeps the chip header-only.
 */
export function previewToolOutput(toolName: string, output: string, expanded = false): ToolPreview | undefined {
	const text = output.trimEnd();
	if (!text) return undefined;

	const lines = text.split("\n");
	const config = previewConfigFor(toolName);
	if (expanded || lines.length <= config.lines) {
		return { text, hiddenLines: 0, position: config.keep === "tail" ? "before" : "after" };
	}

	const shown = config.keep === "tail" ? lines.slice(-config.lines) : lines.slice(0, config.lines);
	return {
		text: shown.join("\n"),
		hiddenLines: lines.length - shown.length,
		position: config.keep === "tail" ? "before" : "after",
	};
}
