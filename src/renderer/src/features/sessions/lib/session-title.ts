/**
 * Session titles.
 *
 * pi only stores a name when the user renames a session; unnamed sessions are
 * identified by their first user message, which `src/main/sessions.ts` reads from
 * the session file (whitespace-collapsed, capped at 200 characters on disk).
 *
 * A first prompt is a sentence, not a title: it can easily be several hundred
 * characters. Titles are therefore shortened here, once, so the sidebar and the
 * header agree and neither has to rely on CSS to rescue the layout.
 */
import type { Locale } from "@shared/domain/settings";
import type { SessionSummary } from "@shared/protocol/types";

import { formatDate, translate } from "../../../i18n/messages";

/** Long enough to identify a conversation, short enough to fit a header. */
export const TITLE_MAX_LENGTH = 48;

/** A sentence boundary below this length is too short to serve as a title. */
const MIN_SENTENCE_LENGTH = 16;

/** Sentence terminators: CJK punctuation plus latin marks followed by a space. */
const SENTENCE_END = /[。！？]|[.!?](?=\s|$)/;

/**
 * Shortens a prompt into a single-line title.
 *
 * Prompts usually open with a one-line request followed by details, so an early
 * sentence boundary makes the best title. Otherwise the cut lands on a word
 * boundary for latin text; CJK has no spaces, so it is cut at the limit. The
 * elision marker keeps it obvious that the title is not the whole prompt.
 */
export function shortenTitle(text: string, max = TITLE_MAX_LENGTH): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= max) return clean;

	const head = clean.slice(0, max);
	const sentence = SENTENCE_END.exec(head);
	if (sentence) {
		const end = sentence.index + 1;
		if (end >= MIN_SENTENCE_LENGTH) return head.slice(0, end).trim();
	}

	const wordEnd = head.lastIndexOf(" ");
	if (wordEnd >= max * 0.6) return `${head.slice(0, wordEnd).trimEnd()}…`;

	return `${head.trimEnd()}…`;
}

/** Title of a sidebar row: an explicit name, else the shortened first message. */
export function sessionTitle(entry: { name?: string; firstMessage: string }, locale: Locale): string {
	return entry.name || shortenTitle(entry.firstMessage) || translate(locale, "session.untitled");
}

/**
 * Title for the session pi has open.
 *
 * `sessions` is the sidebar list, which carries the first message read from disk.
 * A very fresh session has no file yet, so the first prompt is taken from the
 * transcript that is already on screen.
 */
export function activeSessionTitle(
	session: { sessionName?: string; sessionFile?: string } | null | undefined,
	sessions: SessionSummary[],
	firstUserMessage: string,
	locale: Locale,
): string {
	const named = session?.sessionName?.trim();
	if (named) return named;
	const entry = session?.sessionFile ? sessions.find((item) => item.path === session.sessionFile) : undefined;
	if (entry) {
		const title = entry.name || entry.firstMessage;
		if (title) return entry.name ? title : shortenTitle(title);
	}
	const typed = firstUserMessage.replace(/\s+/g, " ").trim();
	if (typed) return shortenTitle(typed);
	return translate(locale, "session.untitled");
}

/** Keep the date, count and full title accessible when the rail only has room for the age. */
export function sessionRowHint(entry: SessionSummary, title: string, locale: Locale): string {
	const count = translate(locale, "sidebar.messages", { count: entry.messageCount });
	return `${title}\n${formatDate(entry.modified, locale)} · ${count}\n${entry.path}`;
}
