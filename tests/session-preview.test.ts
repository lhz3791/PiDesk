/**
 * The archived-session preview: a read-only view that never disturbs the open
 * session. The store talks to `window.pi`, so the bridge is stubbed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const summary = {
	path: "/s/archived.jsonl",
	id: "archived",
	cwd: "/w",
	name: undefined,
	created: "2024-01-01T00:00:00Z",
	modified: "2024-01-02T00:00:00Z",
	messageCount: 2,
	firstMessage: "old question",
};

const other = {
	...summary,
	path: "/s/other.jsonl",
	id: "other",
	firstMessage: "another archived question",
};

const messages = [
	{ role: "user", content: [{ type: "text", text: "old question" }], timestamp: 1 },
	{
		role: "assistant",
		content: [
			{ type: "text", text: "old answer" },
			{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "/w/a.ts" } },
		],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude",
		usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } },
		stopReason: "toolUse",
		timestamp: 2,
	},
	{
		role: "toolResult",
		toolCallId: "call_1",
		toolName: "read",
		content: [{ type: "text", text: "file body" }],
		isError: false,
		timestamp: 3,
	},
];

const readSessionMessages = vi.fn(async (_path: string) => messages);
const restoreSessions = vi.fn(async (paths: string[]) => ({ moved: paths, failed: [] }));

beforeEach(() => {
	readSessionMessages.mockReset();
	readSessionMessages.mockResolvedValue(messages);
	restoreSessions.mockClear();
	(globalThis as unknown as { window: unknown }).window = {
		pi: { readSessionMessages, restoreSessions },
	};
});

async function freshStore() {
	vi.resetModules();
	const mod = await import("../src/renderer/src/app/store");
	// Notices are translated; pin the language so the copy is deterministic.
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	store.setState({
		cwd: "",
		items: [],
		tools: {},
		previewPath: null,
		diffChange: null,
		sessionPreview: null,
		notices: [],
		selection: null,
	});
	return store;
}

describe("archived session preview", () => {
	it("locates a compacted message by id without changing the active conversation", async () => {
		const store = await freshStore();
		readSessionMessages.mockResolvedValueOnce(messages.map((message, i) => ({ ...message, entryId: String(i) })));
		const live = store.getState().items;
		await store.getState().previewSession(summary, "1");
		const preview = store.getState().sessionPreview;
		expect(preview?.historyEntryId).toBe("1");
		expect(preview?.focus?.id).toBe(preview?.items[1]?.id);
		expect(store.getState().items).toBe(live);
		store.getState().closeSessionPreview();
		expect(store.getState().sessionPreview).toBeNull();
	});
	it("loads the stored conversation without touching the open transcript", async () => {
		const store = await freshStore();
		store.setState({ items: [{ id: "live", kind: "user", text: "live question", timestamp: 9 }] });

		await store.getState().previewSession(summary);

		const preview = store.getState().sessionPreview;
		expect(readSessionMessages).toHaveBeenCalledWith(summary.path);
		expect(preview?.loading).toBe(false);
		expect(preview?.items.map((item) => item.kind)).toEqual(["user", "assistant"]);
		// Tool results reach the chips through the preview's own map; the live
		// session's tool runs must stay exactly as they were.
		expect(preview?.tools.call_1).toMatchObject({ toolName: "read", status: "success", output: "file body" });
		expect(store.getState().items.map((item) => item.id)).toEqual(["live"]);
		expect(store.getState().tools).toEqual({});
	});

	it("closes on a second click and follows a click on another row", async () => {
		const store = await freshStore();

		await store.getState().previewSession(summary);
		await store.getState().previewSession(summary);
		expect(store.getState().sessionPreview).toBeNull();

		await store.getState().previewSession(summary);
		await store.getState().previewSession(other);
		expect(store.getState().sessionPreview?.summary.path).toBe(other.path);
	});

	it("gives the main column to whichever viewer was requested last", async () => {
		const store = await freshStore();
		store.setState({ previewPath: "/w/a.ts" });

		await store.getState().previewSession(summary);
		expect(store.getState().previewPath).toBeNull();
		expect(store.getState().sessionPreview?.summary.path).toBe(summary.path);

		store.getState().openPreview("/w/b.ts");
		expect(store.getState().sessionPreview).toBeNull();
		expect(store.getState().previewPath).toBe("/w/b.ts");
	});

	it("ignores a read that finishes after a newer one", async () => {
		const store = await freshStore();
		let finishFirst: (value: typeof messages) => void = () => {};
		const first = new Promise<typeof messages>((resolve) => {
			finishFirst = resolve;
		});
		readSessionMessages.mockImplementationOnce(() => first);

		const opening = store.getState().previewSession(summary);
		await store.getState().previewSession(other);
		finishFirst(messages);
		await opening;

		expect(store.getState().sessionPreview?.summary.path).toBe(other.path);
	});

	it("reports an unreadable file instead of leaving the preview loading", async () => {
		const store = await freshStore();
		readSessionMessages.mockRejectedValueOnce(new Error("unreadable session"));

		await store.getState().previewSession(summary);

		const preview = store.getState().sessionPreview;
		expect(preview?.loading).toBe(false);
		expect(preview?.items).toEqual([]);
		expect(preview?.error).toMatch(/unreadable session/);
	});

	it("closes once the previewed session is restored", async () => {
		const store = await freshStore();
		await store.getState().previewSession(summary);

		await store.getState().restoreOne(summary.path);

		expect(restoreSessions).toHaveBeenCalledWith([summary.path]);
		expect(store.getState().sessionPreview).toBeNull();
	});

	it("hands the column back when the archive view closes", async () => {
		const store = await freshStore();
		store.setState({ archiveOpen: true });
		await store.getState().previewSession(summary);

		store.getState().closeArchive();

		expect(store.getState().archiveOpen).toBe(false);
		expect(store.getState().sessionPreview).toBeNull();
	});
});
