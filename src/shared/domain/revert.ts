/**
 * Taking a user message back out of a conversation.
 *
 * pi's session file is an append-only tree and its RPC has no way to move the
 * leaf, so "撤回" cannot be a pi command. It can, however, be done on the file:
 * the entries below the message being taken back are the branch that follows it,
 * and dropping them leaves a valid session whose leaf is the message before it.
 * pi is then told to reload the file, which is how its in-memory view (and the
 * next request's context) comes to match. pi's own `/tree` does the same thing in
 * memory; this app has to do it through the bytes because the protocol stops at
 * `get_entries`.
 *
 * The rules that decide which entries survive live here, free of fs and IPC, so a
 * unit test can pin them down; reading and writing the file is a thin wrapper in
 * `main/features/sessions`.
 */

/**
 * One line of a session file, as JSON.
 *
 * Deliberately loose: the file is read as untyped JSON, and the header line
 * shares the shape for the parts this module looks at (`id`, `parentId`).
 */
export interface SessionLine {
	id?: unknown;
	parentId?: unknown;
	type?: unknown;
	message?: { role?: unknown; content?: unknown };
}

function idOf(line: SessionLine): string | undefined {
	return typeof line.id === "string" && line.id ? line.id : undefined;
}

function parentOf(line: SessionLine): string | undefined {
	return typeof line.parentId === "string" && line.parentId ? line.parentId : undefined;
}

/**
 * Whether `line` sits below `rootId`.
 *
 * A walk up the parents rather than a subtree collect: the answer for one entry
 * is a handful of hops, while collecting a subtree visits the whole file.
 */
function isBelow(byId: Map<string, SessionLine>, line: SessionLine, rootId: string): boolean {
	const seen = new Set<string>();
	let current = parentOf(line);
	while (current && !seen.has(current)) {
		if (current === rootId) return true;
		seen.add(current);
		const parent = byId.get(current);
		current = parent ? parentOf(parent) : undefined;
	}
	return false;
}

interface RevertedSession {
	/** Every line that remains, in file order, ready to be joined by newlines. */
	lines: SessionLine[];
	/** True when the message was found and something was actually removed. */
	removed: boolean;
}

/**
 * The lines of a session file once one user message and its reply are gone.
 *
 * Everything that is not part of the message's own subtree survives, including
 * entries on branches the message was never on: the cut is anchored on the entry
 * the user pointed at, not on its position in the file, because a session holds
 * abandoned branches too and dropping them would lose history nobody asked to
 * remove.
 */
export function revertSessionContent(options: {
	lines: readonly SessionLine[];
	removedEntryId: string;
}): RevertedSession {
	const { lines, removedEntryId } = options;
	const byId = new Map<string, SessionLine>();
	for (const line of lines) {
		const id = idOf(line);
		if (id) byId.set(id, line);
	}
	if (!byId.has(removedEntryId)) return { lines: [...lines], removed: false };
	const kept = lines.filter((line) => idOf(line) !== removedEntryId && !isBelow(byId, line, removedEntryId));
	return { lines: kept, removed: true };
}

/**
 * The text and images a stored user message carries.
 *
 * The composer gets these back so the prompt can be edited and re-sent verbatim,
 * attachments included; pi never repeats them in an RPC answer.
 */
export function draftFromEntry(entry: SessionLine | undefined): {
	text: string;
	images?: { type: "image"; data: string; mimeType: string }[];
} {
	if (!entry || entry.type !== "message" || entry.message?.role !== "user") return { text: "" };
	const content = entry.message.content;
	if (typeof content === "string") return { text: content };
	if (!Array.isArray(content)) return { text: "" };

	const parts: string[] = [];
	const images: { type: "image"; data: string; mimeType: string }[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const typed = block as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown };
		if (typed.type === "text" && typeof typed.text === "string") parts.push(typed.text);
		else if (typed.type === "image" && typeof typed.data === "string" && typeof typed.mimeType === "string") {
			images.push({ type: "image", data: typed.data, mimeType: typed.mimeType });
		}
	}
	const text = parts.join("\n");
	return images.length > 0 ? { text, images } : { text };
}
