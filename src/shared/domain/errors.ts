/** Normalizes anything thrown into a user-readable message. */
export function errorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	// The extra `Error:` label is plumbing, not part of what pi said.
	return message.replace(/^Error: /, "");
}
