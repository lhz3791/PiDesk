import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionSummary, TranscriptMessage } from "@shared/protocol/types";
import { emptyPaneView } from "../src/renderer/src/features/split/model";
import { emptyWorkspaceView } from "../src/renderer/src/features/workspace/model";

// The server renderer normally reads the initial store instead of the selected session.
vi.mock("../src/renderer/src/app/store", async (importOriginal) => {
	const { usePiStore } = await importOriginal<typeof import("../src/renderer/src/app/store")>();
	return {
		usePiStore: Object.assign(
			<T>(select: (state: ReturnType<typeof usePiStore.getState>) => T) => select(usePiStore.getState()),
			usePiStore,
		),
	};
});

const codex = "acp://codex/locked";
const lock = "thread-store conflict: thread locked already has an active writer";
const current = "/w/current.jsonl";
const messages: TranscriptMessage[] = [{ role: "user", content: "saved question", timestamp: 1 }];
const bridge = {
	switchSession: vi.fn(),
	readSessionMessages: vi.fn(),
	deleteSessions: vi.fn(),
	renameSession: vi.fn(),
};
function entry(path: string, cwd = "/w"): SessionSummary {
	return { path, id: "locked", cwd, firstMessage: "saved question", created: "", modified: "", messageCount: 1 };
}
beforeEach(() => {
	vi.resetAllMocks();
	bridge.readSessionMessages.mockResolvedValue(messages);
	bridge.switchSession.mockResolvedValue({ status: "error", message: lock });
	vi.stubGlobal("window", { pi: bridge, addEventListener: vi.fn(), matchMedia: () => ({ matches: false }) });
});
afterEach(() => vi.unstubAllGlobals());

async function setup(target = entry(codex)) {
	const { usePiStore: store } = await import("../src/renderer/src/app/store");
	const { useUiStore } = await import("../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "zh" });
	const key = target.cwd;
	store.setState(store.getInitialState(), true);
	store.setState({
		cwd: "/w",
		activeWorkspaceKey: "/w",
		activePath: current,
		activeSessionKey: "old",
		status: "ready",
		items: [{ kind: "user", text: "previous", timestamp: 1, id: "u" }],
		sessions: key === "/w" ? [target] : [],
		workspaces: { [key]: { ...emptyWorkspaceView({ key, cwd: key, label: "folder" }), sessions: [target] } },
		refreshDetails: vi.fn(async () => {}),
	});
	return store;
}

describe("writer conflicts when selecting a project session", () => {
	it("shows saved messages without activating, editing or restoring the locked thread", async () => {
		const store = await setup();
		const before = store.getState();
		await before.openWorkspaceSession("/w", codex);
		const state = store.getState();
		expect(bridge.readSessionMessages).toHaveBeenCalledExactlyOnceWith(codex);
		expect(state).toMatchObject({
			status: "ready",
			activePath: current,
			activeSessionKey: "old",
			opening: null,
			notices: [],
		});
		expect(state.items).toBe(before.items);
		const preview = state.sessionPreview!;
		expect(preview).toMatchObject({
			locked: true,
			readOnly: true,
			loading: false,
			items: [{ text: "saved question" }],
		});
		const { default: App } = await import("../src/renderer/src/app/App");
		const html = renderToStaticMarkup(createElement(App));
		const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
		expect(main).toContain('<h1 title="saved question">saved question</h1>');
		expect(main).toContain('class="topbar-subtitle">locked<');
		expect(main).toContain("只读");
		expect(main).toContain("insights-button");
		expect(main).toContain('data-preview="true"');
		expect(main).toContain('class="transcript"');
		expect(main).toMatch(/transcript-inner.*saved question/s);
		expect(main).not.toMatch(/关闭预览|重试打开|会话被占用|message-actions|previous/);
		const id = preview.items[0]!.id;
		state.focusTranscriptItem(id);
		expect(store.getState().sessionPreview?.focus?.id).toBe(id);
		expect(store.getState().transcriptFocus).toBeUndefined();
		await state.renameSession(codex, "changed");
		await state.deleteSessions([codex]);
		expect(bridge.deleteSessions).not.toHaveBeenCalled();
		expect(bridge.renameSession).not.toHaveBeenCalled();
		await state.switchSession(current);
		expect(store.getState().sessionPreview).toBeNull();
		expect(bridge.switchSession).toHaveBeenCalledTimes(1);
	});
	it("keeps the other split pane visible while the selected column is read-only", async () => {
		const store = await setup();
		const view = emptyPaneView();
		view.items = [{ kind: "user", text: "other pane", id: "p", timestamp: 2 }];
		store.setState({
			extraPanes: [{ openId: Symbol(), path: "/w/b.jsonl", cwd: "/w", workspaceKey: "/w", status: "ready", view }],
			widgets: { old: ["old widget"] },
		});
		await store.getState().switchSession(codex);
		const { default: App } = await import("../src/renderer/src/app/App");
		const html = renderToStaticMarkup(createElement(App));
		expect(html).toContain('class="split-pane-status">只读<');
		expect(html).toMatch(/transcript-inner.*saved question/s);
		expect(html).toContain("other pane");
		expect(html).not.toMatch(/关闭预览|重试打开|old widget|previous/);
	});
	it.each([
		["pi", "/w/a.jsonl"],
		["opencode", "acp://opencode/example"],
		["codex", codex],
	] as const)(
		"keeps live and reopened %s sessions editable when there is no writer conflict",
		async (harnessId, path) => {
			const store = await setup(entry(path));
			const { default: App } = await import("../src/renderer/src/app/App");
			bridge.switchSession.mockResolvedValueOnce({
				status: "ready",
				sessionPath: path,
				sessionKey: "reopened",
				harnessId,
				transcript: messages,
			});
			store.setState({ activeHarness: harnessId, activePath: harnessId === "pi" ? current : `acp://${harnessId}/old` });
			const expectEditable = (expected: string) => {
				const html = renderToStaticMarkup(createElement(App));
				expect(html.slice(html.indexOf("transcript-inner"), html.indexOf("</main>"))).toContain(expected);
				expect(html).toContain('class="composer"');
				expect(html).not.toMatch(/只读|data-preview="true"|关闭预览/);
			};
			expectEditable("previous");
			await store.getState().switchSession(path);
			expectEditable("saved question");
		},
	);
	it("allows repeated read-only opens and resumes normally after the lock clears", async () => {
		const store = await setup();
		bridge.switchSession.mockRejectedValueOnce(new Error("Codex thread retained by PiDesk"));
		await store.getState().switchSession(codex);
		expect(store.getState().sessionPreview?.locked).toBe(true);
		await store.getState().switchSession(codex);
		expect(store.getState().sessionPreview?.locked).toBe(true);
		expect(bridge.readSessionMessages).toHaveBeenCalledTimes(2);
		bridge.switchSession.mockResolvedValueOnce({
			status: "ready",
			sessionPath: codex,
			sessionKey: "new",
			harnessId: "codex",
			transcript: messages,
		});
		await store.getState().switchSession(codex);
		expect(store.getState()).toMatchObject({
			activeSessionKey: "new",
			activePath: codex,
			sessionPreview: null,
			status: "ready",
		});
	});
	it("handles a different project and drops a stale read after closing", async () => {
		const store = await setup(entry(codex, "/other"));
		let finish!: (rows: TranscriptMessage[]) => void;
		bridge.readSessionMessages.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const opening = store.getState().openWorkspaceSession("/other", codex);
		await vi.waitFor(() => expect(store.getState().sessionPreview?.summary.cwd).toBe("/other"));
		store.getState().closeSessionPreview();
		finish(messages);
		await opening;
		expect(store.getState()).toMatchObject({ sessionPreview: null, cwd: "/w", activePath: current });
	});
	it("keeps the previous conversation intact when the read also fails", async () => {
		const store = await setup();
		bridge.readSessionMessages.mockRejectedValueOnce(new Error("raw diagnostic"));
		await store.getState().switchSession(codex);
		expect(store.getState().sessionPreview?.error).toContain("无法读取");
		expect(store.getState()).toMatchObject({ status: "ready", activePath: current });
	});
	it.each(["/w/a.jsonl", "acp://opencode/example", codex])(
		"does not treat a running turn as a writer conflict for %s",
		async (path) => {
			const store = await setup(entry(path));
			bridge.switchSession.mockRejectedValueOnce(new Error("session is busy"));
			await store.getState().switchSession(path);
			expect(store.getState().sessionPreview).toBeNull();
			expect(store.getState().notices).toHaveLength(1);
			expect(bridge.readSessionMessages).not.toHaveBeenCalled();
		},
	);
});
