/**
 * The credential half of a custom model provider.
 *
 * pi reads a provider's API key from `auth.json` before it looks at
 * `models.json`, so a key the user types in the settings form belongs here: the
 * model file is a document people copy between machines, and a secret in it
 * would be shared along with the endpoint. Everything else in `auth.json`
 * (OAuth sessions, keys stored by `pi auth`) is kept exactly as it was.
 */

/** pi's credential entry for an API-key provider. */
interface ApiKeyCredential {
	type: "api_key";
	key: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Parses an `auth.json` body, reporting corruption instead of replacing the file. */
export function parseAuth(source: string | undefined): Record<string, unknown> {
	if (source === undefined || !source.trim()) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(source);
	} catch {
		throw new Error("auth.json is not valid JSON");
	}
	if (!isRecord(parsed)) throw new Error("auth.json must contain a JSON object");
	return { ...parsed };
}

/**
 * Sets one provider's key, moves an entry, or removes it, and returns the next
 * document. A provider entry of another type (an OAuth session) is replaced only
 * when the user actually stores a key: that is the one action which makes the
 * stored session unusable anyway.
 */
export function withApiKey(
	entries: Record<string, unknown>,
	providerId: string,
	key: string | null,
): Record<string, unknown> {
	const next = { ...entries };
	if (key === null) delete next[providerId];
	else next[providerId] = { type: "api_key", key } satisfies ApiKeyCredential;
	return next;
}

export function serializeAuth(entries: Record<string, unknown>): string {
	return `${JSON.stringify(entries, null, 2)}\n`;
}

/** The stored key of one provider, when it is a plain API key. */
export function storedApiKey(entries: Record<string, unknown>, providerId: string): string | undefined {
	const entry = entries[providerId];
	const key = isRecord(entry) && entry.type === "api_key" ? entry.key : undefined;
	return typeof key === "string" && key ? key : undefined;
}
