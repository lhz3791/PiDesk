/** Strips ANSI CSI/OSC/escape sequences and carriage returns from diagnostic text. */
export function stripAnsi(text: string): string {
	// Match OSC (BEL or ST terminated), CSI (final byte @..~), and 2-byte ESC sequences.
	// eslint-disable-next-line no-control-regex
	return text.replace(/\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~]|.)|\r/g, "");
}

/** Normalizes anything thrown into a user-readable message. */
export function errorMessage(error: unknown): string {
	const raw = error instanceof Error ? error.message : String(error);
	// The extra `Error:` label is plumbing, not part of what pi said.
	return stripAnsi(raw).replace(/^Error: /, "");
}
