import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetPiStore, usePiStore } from "../src/renderer/src/app/store";
import type { PiStatusPayload, TranscriptMessage } from "../src/shared/protocol/types";
import { sessionState } from "./helpers/session";

const pi = "/w/a.jsonl";
const opencode = "acp://opencode/ses_b";

function history(text: string): TranscriptMessage[] {
	return [
		{ role: "user", content: text, timestamp: 1 },
		{
			role: "toolResult",
			toolCallId: "read",
			toolName: "read",
			content: [{ type: "text", text }],
			isError: false,
			timestamp: 2,
		},
	];
}

function ready(path: string): PiStatusPayload {
	return {
		cwd: "/w",
		status: "ready",
		sessionKey: path === pi ? "k-a" : "k-b",
		sessionPath: path,
		state: sessionState(path, { messageCount: 2 }),
		...(path === opencode ? { harnessId: "opencode", transcript: history("HI") } : {}),
	};
}

const getMessages = vi.fn<(key: string) => Promise<TranscriptMessage[]>>();

beforeEach(() => {
	resetPiStore();
	getMessages.mockReset();
	const empty = async () => [];
	vi.stubGlobal("window", {
		pi: {
			switchSession: async (path: string) => ready(path),
			getMessages,
			getAvailableModels: empty,
			getAvailableThinkingLevels: empty,
			getSessionStats: async () => null,
			listSessions: empty,
			listArchivedSessions: empty,
			getLiveSessions: empty,
		},
	});
});

afterEach(() => vi.unstubAllGlobals());

async function openWithPendingRead() {
	const store = usePiStore;
	store.setState({ cwd: "/w" });
	let resolve!: (messages: TranscriptMessage[]) => void;
	const pending = new Promise<TranscriptMessage[]>((done) => {
		resolve = done;
	});
	getMessages.mockReturnValueOnce(pending);
	await store.getState().switchSession(pi);
	return {
		store,
		async finish() {
			resolve(history("old pi"));
			await pending;
		},
	};
}

describe("live transcript isolation", () => {
	it("keeps OpenCode messages and tool results when the previous pi read finishes", async () => {
		const { store, finish } = await openWithPendingRead();
		await store.getState().switchSession(opencode);
		await finish();
		expect(store.getState()).toMatchObject({
			activeSessionKey: "k-b",
			items: [{ text: "HI" }],
			tools: { read: { output: "HI" } },
		});
		expect(getMessages).toHaveBeenCalledWith("k-a");
	});

	it("reloads an unfinished snapshot and ignores the first read after switching back", async () => {
		const { store, finish } = await openWithPendingRead();
		await store.getState().switchSession(opencode);
		getMessages.mockResolvedValueOnce(history("current pi"));
		await store.getState().switchSession(pi);
		await finish();
		expect(store.getState()).toMatchObject({
			activeSessionKey: "k-a",
			items: [{ text: "current pi" }],
			tools: { read: { output: "current pi" } },
		});
		expect(getMessages).toHaveBeenCalledTimes(2);
	});

	it("keeps a newer read on the same session", async () => {
		const { store, finish } = await openWithPendingRead();
		getMessages.mockResolvedValueOnce(history("after revert"));
		await store.getState().loadTranscript();
		await finish();
		expect(store.getState().items.map((item) => item.text)).toEqual(["after revert"]);
	});

	it("retries when the native switch rejects the old read before the view changes", async () => {
		const { usePiStore: store } = await import("../src/renderer/src/app/store");
		store.setState({ cwd: "/w" });
		getMessages.mockRejectedValueOnce(new Error("Session changed"));
		await store.getState().switchSession(pi);
		await store.getState().switchSession(opencode);
		getMessages.mockResolvedValueOnce(history("retried pi"));
		await store.getState().switchSession(pi);
		expect(store.getState().items.map((item) => item.text)).toEqual(["retried pi"]);
	});
});
