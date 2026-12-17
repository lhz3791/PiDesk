import { useMemo } from "react";

import { useUiStore } from "../app/settings-store";
import { translate, type MessageKey, type MessageParams } from "./messages";

/** Translator bound to the current locale; re-renders when the language changes. */
export function useT(): (key: MessageKey, params?: MessageParams) => string {
	const locale = useUiStore((state) => state.locale);
	return useMemo(() => (key: MessageKey, params?: MessageParams) => translate(locale, key, params), [locale]);
}

/** Translator for non-React callers (store actions), using the current locale. */
export function t(key: MessageKey, params?: MessageParams): string {
	return translate(useUiStore.getState().locale, key, params);
}

export { formatDate, formatRelativeTime } from "./messages";
export type { MessageKey, MessageParams } from "./messages";
