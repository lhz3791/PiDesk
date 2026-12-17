/**
 * Taking a prompt back.
 *
 * pi cannot move a session's leaf over RPC, so reverting is a cut of the session
 * file: the user message and everything the reply grew out of it go, and every
 * other branch in the file stays. These cases pin the shape of the cut down
 * without touching the filesystem, because getting it wrong deletes a
 * conversation the user never asked to lose.
 */
import { describe, expect, it } from "vitest";

import { draftFromEntry, revertSessionContent, type SessionLine } from "../src/shared/domain/revert";

function user(id: string, parentId: string | null, text: string): SessionLine {
	return { type: "message", id, parentId, message: { role: "user", content: text } };
}

function assistant(id: string, parentId: string | null, text: string): SessionLine {
	return { type: "message", id, parentId, message: { role: "assistant", content: [{ type: "text", text }] } };
}

function toolResult(id: string, parentId: string | null): SessionLine {
	return { type: "message", id, parentId, message: { role: "toolResult", content: [] } };
}

const header: SessionLine = { type: "session", id: "s1", parentId: null };

/** A session with two prompts; the second one has an assistant reply and a tool result. */
function linear(): SessionLine[] {
	return [
		header,
		user("u1", null, "first"),
		assistant("a1", "u1", "first reply"),
		user("u2", "a1", "second"),
		assistant("a2", "u2", "second reply"),
		toolResult("t2", "a2"),
	];
}

const ids = (lines: readonly SessionLine[]): string[] => lines.map((line) => String(line.id));

describe("revertSessionContent", () => {
	it("drops the prompt and everything its reply grew", () => {
		const result = revertSessionContent({ lines: linear(), removedEntryId: "u2" });
		expect(result.removed).toBe(true);
		expect(ids(result.lines)).toEqual(["s1", "u1", "a1"]);
	});

	it("keeps the file as it is when the message is not in it", () => {
		const lines = linear();
		const result = revertSessionContent({ lines, removedEntryId: "gone" });
		expect(result.removed).toBe(false);
		expect(result.lines).toEqual(lines);
	});

	it("takes the whole conversation when the first prompt goes", () => {
		const result = revertSessionContent({ lines: linear(), removedEntryId: "u1" });
		expect(ids(result.lines)).toEqual(["s1"]);
	});

	it("leaves another branch alone", () => {
		// u2 was sent twice on purpose: the first attempt is an abandoned branch that
		// hangs off a1, and taking back the second one must not touch it.
		const lines = [
			header,
			user("u1", null, "first"),
			assistant("a1", "u1", "first reply"),
			user("u2", "a1", "second"),
			assistant("a2", "u2", "abandoned reply"),
			user("u3", "a1", "second"),
			assistant("a3", "u3", "second reply"),
		];
		const result = revertSessionContent({ lines, removedEntryId: "u3" });
		expect(ids(result.lines)).toEqual(["s1", "u1", "a1", "u2", "a2"]);
	});

	it("is not fooled by a parent chain that loops", () => {
		const lines = [header, { type: "message", id: "x", parentId: "y" }, { type: "message", id: "y", parentId: "x" }];
		expect(() => revertSessionContent({ lines, removedEntryId: "x" })).not.toThrow();
	});
});

describe("draftFromEntry", () => {
	it("returns the prompt and its images for the composer", () => {
		const entry: SessionLine = {
			type: "message",
			id: "u1",
			parentId: null,
			message: {
				role: "user",
				content: [
					{ type: "text", text: "what is this?" },
					{ type: "image", data: "AAAA", mimeType: "image/png" },
				],
			},
		};
		expect(draftFromEntry(entry)).toEqual({
			text: "what is this?",
			images: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
		});
	});

	it("handles a string prompt and drops the image key when there is none", () => {
		expect(draftFromEntry(user("u1", null, "plain"))).toEqual({ text: "plain" });
	});

	it("answers nothing for an entry that is not a user message", () => {
		expect(draftFromEntry(assistant("a1", null, "hi"))).toEqual({ text: "" });
		expect(draftFromEntry(undefined)).toEqual({ text: "" });
	});
});
