import type { StoreApi } from "../../../app/store-api";
import { useUiStore } from "../../../app/settings-store";
import { itemsFromMessages, toolsFromMessages } from "./transcript";

export async function loadEarlier({ get, set }: StoreApi, limit = 80, panePath?: string): Promise<boolean> {
	const state = get();
	const pane = panePath ? state.extraPanes.find((entry) => entry.path === panePath) : undefined;
	const key = panePath ? pane?.sessionKey : state.activeSessionKey;
	const view = pane?.view ?? state;
	const offset = view.transcriptOffset;
	if (!key || view.loadingEarlier || offset <= 0 || !window.pi.getMessagesPage) return false;

	const update = (
		patch: Partial<Pick<typeof view, "items" | "tools" | "loadingEarlier" | "transcriptOffset" | "transcriptTotal">>,
	) => {
		if (!pane) set(patch);
		else
			set((prev) => ({
				extraPanes: prev.extraPanes.map((entry) =>
					entry.sessionKey === key ? { ...entry, view: { ...entry.view, ...patch } } : entry,
				),
			}));
	};
	const current = () => {
		const latest = get();
		const target = pane
			? latest.extraPanes.find((entry) => entry.openId === pane.openId && entry.sessionKey === key)?.view
			: latest.activeSessionKey === key
				? latest
				: undefined;
		return target?.transcriptOffset === offset && target.loadingEarlier ? target : undefined;
	};
	update({ loadingEarlier: true });
	try {
		const page = await window.pi.getMessagesPage(key, offset, limit);
		const latest = current();
		if (!latest) return false;
		if (page.offset >= offset || page.offset + page.messages.length !== offset) return false;
		update({
			loadingEarlier: false,
			transcriptOffset: page.offset,
			transcriptTotal: page.total,
			items: [...itemsFromMessages(page.messages, useUiStore.getState().locale), ...latest.items],
			tools: { ...toolsFromMessages(page.messages), ...latest.tools },
		});
		return true;
	} catch {
		return false;
	} finally {
		if (current()) update({ loadingEarlier: false });
	}
}
