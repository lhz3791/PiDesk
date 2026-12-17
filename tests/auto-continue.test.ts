/**
 * The automatic continuation must be visible while it waits, and it must belong
 * to the session that scheduled it. A wait announced for a background session
 * is buffered with that session's events; a settle or a start of the continuation
 * clears the strip before the turn lands.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { usePiStore } from "../src/renderer/src/app/store";
import type { AgentEvent } from "../src/shared/protocol/types";

beforeEach(() => {
	usePiStore.setState({
		cwd: "/w",
		activeSessionKey: "k-a",
		activePath: "/a.jsonl",
		status: "ready",
		session: null,
		items: [],
		streaming: null,
		notices: [],
		autoContinue: null,
	});
});

function handle(events: AgentEvent[]): void {
	for (const event of events) usePiStore.getState().handleEvent(event);
}

describe("auto-continue wait", () => {
	it("shows the scheduled wait for the session on screen", () => {
		handle([
			{
				type: "auto_continue",
				sessionKey: "k-a",
				sessionPath: "/a.jsonl",
				attempt: 2,
				maxAttempts: 3,
				delayMs: 4_000,
			},
		]);

		expect(usePiStore.getState().autoContinue).toEqual({
			sessionKey: "k-a",
			sessionPath: "/a.jsonl",
			attempt: 2,
			maxAttempts: 3,
			delayMs: 4_000,
		});
	});

	it("keeps a background session's wait out of the open view", () => {
		// Background events are buffered until that session is opened again; the
		// composer of the session on screen must not claim another one's failure.
		handle([
			{
				type: "auto_continue",
				sessionKey: "k-b",
				sessionPath: "/b.jsonl",
				attempt: 1,
				maxAttempts: 3,
				delayMs: 2_000,
			},
		]);

		expect(usePiStore.getState().autoContinue).toBeNull();
	});

	it("clears the wait when the continuation is stopped", () => {
		handle([
			{
				type: "auto_continue",
				sessionKey: "k-a",
				sessionPath: "/a.jsonl",
				attempt: 1,
				maxAttempts: 3,
				delayMs: 2_000,
			},
			{
				type: "auto_continue",
				sessionKey: "k-a",
				sessionPath: "/a.jsonl",
				cancelled: true,
				attempt: 0,
				maxAttempts: 0,
				delayMs: 0,
			},
		]);

		expect(usePiStore.getState().autoContinue).toBeNull();
	});

	it("clears the wait once the continuation turn starts", () => {
		handle([
			{
				type: "auto_continue",
				sessionKey: "k-a",
				sessionPath: "/a.jsonl",
				attempt: 1,
				maxAttempts: 3,
				delayMs: 2_000,
			},
			{ type: "agent_start", sessionKey: "k-a", sessionPath: "/a.jsonl" },
		]);

		expect(usePiStore.getState().autoContinue).toBeNull();
	});
});
