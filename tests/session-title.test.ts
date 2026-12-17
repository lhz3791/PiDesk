/**
 * Header/sidebar title resolution.
 *
 * pi stores a session name only when the user renames it; unnamed sessions are
 * identified by their first user message. Both surfaces must agree, otherwise the
 * header says "New session" for a conversation the sidebar has already titled.
 */
import { describe, expect, it } from "vitest";

import { translate } from "../src/renderer/src/i18n/messages";
import {
	activeSessionTitle,
	sessionTitle,
	shortenTitle,
	TITLE_MAX_LENGTH,
} from "../src/renderer/src/features/sessions/lib/session-title";
import type { Locale } from "../src/shared/domain/settings";
import type { SessionSummary } from "../src/shared/protocol/types";

const en: Locale = "en";
const UNTITLED_SESSION = translate(en, "session.untitled");

const summary = (over: Partial<SessionSummary>): SessionSummary => ({
	path: "/s/a.jsonl",
	id: "a",
	cwd: "/w",
	created: "2024-01-01T00:00:00Z",
	modified: "2024-01-01T00:00:00Z",
	messageCount: 2,
	firstMessage: "first question",
	...over,
});

describe("sessionTitle", () => {
	it("prefers an explicit name", () => {
		expect(sessionTitle({ name: "Refactor auth", firstMessage: "hi" }, en)).toBe("Refactor auth");
	});

	it("falls back to the first message, then to the new-session placeholder", () => {
		expect(sessionTitle({ firstMessage: "hi" }, en)).toBe("hi");
		expect(sessionTitle({ firstMessage: "" }, en)).toBe(UNTITLED_SESSION);
	});
});

describe("shortenTitle", () => {
	it("leaves short titles untouched", () => {
		expect(shortenTitle("Fix the build")).toBe("Fix the build");
		expect(shortenTitle("Count from 1 to 20.")).toBe("Count from 1 to 20.");
	});

	it("cuts long prompts at a word boundary and marks the elision", () => {
		const title = shortenTitle(
			"session menu button is not centered and the delete action says Delete session please fix it",
		);
		expect(title.length).toBeLessThanOrEqual(TITLE_MAX_LENGTH + 1);
		expect(title.endsWith("…")).toBe(true);
		expect(title).not.toMatch(/\s…$/);
	});

	it("prefers an early sentence boundary over a mid-word cut", () => {
		const title = shortenTitle("Count from 1 to 20. Then explain streaming token throughput in detail please");
		expect(title).toBe("Count from 1 to 20.");
	});

	it("handles CJK prompts, which have no spaces to cut at", () => {
		const prompt =
			"session菜单按钮，三个点的图标不居中；其中的Delete session简化为Delete；移除AI消息最后的复制和token速度，将token速度实时展示在底部状态栏";
		const title = shortenTitle(prompt);
		expect(title.length).toBeLessThanOrEqual(TITLE_MAX_LENGTH + 1);
		expect(title.endsWith("…")).toBe(true);
	});

	it("collapses whitespace so a multi-line prompt stays one line", () => {
		expect(shortenTitle("  explain   the\n\nbuild  ")).toBe("explain the build");
	});
});

describe("activeSessionTitle", () => {
	it("uses the open session's row when pi has no name", () => {
		const title = activeSessionTitle({ sessionFile: "/s/a.jsonl" }, [summary({})], "", en);
		expect(title).toBe("first question");
	});

	it("shortens a long first message from the session file", () => {
		const long = "Count from 1 to 20. Then explain the streaming token throughput behaviour in great detail";
		const title = activeSessionTitle({ sessionFile: "/s/a.jsonl" }, [summary({ firstMessage: long })], "", en);
		expect(title).toBe("Count from 1 to 20.");
	});

	it("prefers pi's name over the sidebar row", () => {
		const title = activeSessionTitle(
			{ sessionName: "Refactor auth", sessionFile: "/s/a.jsonl" },
			[summary({})],
			"",
			en,
		);
		expect(title).toBe("Refactor auth");
	});

	it("uses the first prompt for a session whose file does not exist yet", () => {
		// pi only writes the file after the first turn starts, so the row is missing.
		const title = activeSessionTitle({ sessionFile: "/s/new.jsonl" }, [], "  explain   the build\nplease ", en);
		expect(title).toBe("explain the build please");
	});

	it("shortens a long first prompt in the header too", () => {
		const long = "a".repeat(10) + " " + "word ".repeat(40);
		expect(activeSessionTitle({ sessionFile: "/s/new.jsonl" }, [], long, en).length).toBeLessThanOrEqual(
			TITLE_MAX_LENGTH + 1,
		);
	});

	it("falls back to the placeholder for an untouched session", () => {
		expect(activeSessionTitle({ sessionFile: "/s/new.jsonl" }, [], "", en)).toBe(UNTITLED_SESSION);
		expect(activeSessionTitle(null, [], "", en)).toBe(UNTITLED_SESSION);
	});
});
