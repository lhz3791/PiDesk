import { afterEach, beforeEach, vi } from "vitest";
import { sessionState } from "./session";

export const bridge = {
	prompt: vi.fn(),
	steer: vi.fn(),
	followUp: vi.fn(),
	abort: vi.fn(),
	clearQueue: vi.fn(),
	getForkMessages: vi.fn(),
	fork: vi.fn(),
	revert: vi.fn(),
	getState: vi.fn(),
	getAvailableModels: vi.fn(),
	getAvailableThinkingLevels: vi.fn(),
	getSessionStats: vi.fn(),
	getMessages: vi.fn(),
	loadTranscript: vi.fn(),
	listSessions: vi.fn(),
	listArchivedSessions: vi.fn(),
	getLiveSessions: vi.fn(),
	newSession: vi.fn(),
	setConfigOption: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.getMessages.mockResolvedValue([]);
	bridge.listSessions.mockResolvedValue([]);
	bridge.listArchivedSessions.mockResolvedValue([]);
	bridge.getLiveSessions.mockResolvedValue([]);
	bridge.getForkMessages.mockResolvedValue([]);
	bridge.fork.mockResolvedValue({ text: "", cancelled: false });
	bridge.abort.mockResolvedValue(undefined);
	bridge.clearQueue.mockResolvedValue(undefined);
	bridge.revert.mockResolvedValue({ text: "" });
	bridge.getAvailableModels.mockResolvedValue([]);
	bridge.getAvailableThinkingLevels.mockResolvedValue([]);
	bridge.getSessionStats.mockResolvedValue(undefined);
	(globalThis as unknown as { window: unknown }).window = {
		pi: bridge,
		dispatchEvent: vi.fn(),
	};
});

afterEach(() => {
	delete (globalThis as unknown as { window?: unknown }).window;
});

export async function freshStore(streaming: boolean) {
	vi.resetModules();
	const mod = await import("../../src/renderer/src/app/store");
	const { useUiStore } = await import("../../src/renderer/src/app/settings-store");
	useUiStore.setState({ locale: "en" });
	const store = mod.usePiStore;
	bridge.getState.mockResolvedValue(sessionState("/a.jsonl", { isStreaming: streaming }));
	store.setState({
		status: "ready",
		activeSessionKey: "k-a",
		activePath: "/a.jsonl",
		session: sessionState("/a.jsonl", { isStreaming: streaming }),
		queue: { steering: [], followUp: [] },
		items: [],
		notices: [],
	});
	return store;
}
