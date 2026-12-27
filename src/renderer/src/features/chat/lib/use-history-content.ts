import { useEffect, useState } from "react";
import { isMobileRemote, mobileHistoryContent } from "../../../app/bridge-mobile";
import { tauriCore } from "../../../app/bridge-tauri";
import { clampOutput, imagesOfContent, textOfContent } from "./transcript";

export function decodeHistoryContent(bytes: unknown) {
	if (!(bytes instanceof ArrayBuffer)) throw new Error("Invalid history response");
	const blocks: unknown = JSON.parse(new TextDecoder().decode(bytes));
	if (!Array.isArray(blocks)) throw new Error("Invalid history content");
	return { output: clampOutput(textOfContent(blocks)), images: imagesOfContent(blocks) };
}

type Content = ReturnType<typeof decodeHistoryContent>;
const pending = new Map<string, Promise<Content>>();

// A split pane and the active view can request the same payload in one paint.
// Share only that in-flight request, never retain the resulting image here.
function load(key: string) {
	const previous = pending.get(key);
	if (previous) return previous;
	const raw = isMobileRemote()
		? mobileHistoryContent(key)
		: Promise.resolve(tauriCore()?.invoke("history_content", { key }));
	const request = raw.then(decodeHistoryContent).finally(() => pending.delete(key));
	pending.set(key, request);
	return request;
}

export function useHistoryContent(key?: string) {
	const [result, setResult] = useState<{ key: string; content: Content | null }>();
	// Release the previous large string on close, not just on page unmount.
	if (result && result.key !== key) setResult(undefined);
	useEffect(() => {
		if (!key) return;
		let active = true;
		const finish = (content: Content | null) => {
			if (active) setResult({ key, content });
		};
		void load(key).then(finish, () => finish(null));
		return () => {
			active = false;
		};
	}, [key]);
	return result?.key === key ? result?.content : undefined;
}
