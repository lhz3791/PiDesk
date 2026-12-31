import { useEffect, useMemo, useState } from "react";
import { errorMessage } from "@shared/domain/errors";
import { scopeModelKey } from "@shared/domain/model-scope";
import type { DefaultModel } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { t, useT } from "../../../i18n";
import { Icon } from "../../../shared/ui";

/** Reload on each open so changes made in another session stay visible.
 * A late read or write belongs only to the picker that requested it. */
export function useModelFavorites(sessionKey: string | undefined) {
	const source = useMemo(() => ({ sessionKey }), [sessionKey]);
	const [state, setState] = useState<{ source: typeof source; keys: string[]; saving: boolean }>();

	useEffect(() => {
		if (!source.sessionKey || !window.pi.getModelFavorites) return;
		let current = true;
		void window.pi.getModelFavorites(source.sessionKey).then(
			(keys) => {
				if (current) setState({ source, keys, saving: false });
			},
			(error) => {
				if (current) usePiStore.getState().pushNotice("error", t("picker.favoritesReadFailed"), errorMessage(error));
			},
		);
		return () => {
			current = false;
		};
	}, [source]);

	if (!sessionKey || state?.source !== source) return undefined;
	const { keys, saving } = state;
	const toggle = async ({ provider, id }: DefaultModel) => {
		if (saving) return;
		const enabled = !keys.includes(scopeModelKey({ provider, id }));
		setState({ ...state, saving: true });
		try {
			const result = await window.pi.setModelFavorite(sessionKey, { provider, id }, enabled);
			setState((prev) => (prev?.source === source ? { source, keys: result, saving: false } : prev));
		} catch (error) {
			setState((prev) => (prev?.source === source ? state : prev));
			if (usePiStore.getState().activeSessionKey === sessionKey)
				usePiStore.getState().pushNotice("error", t("picker.favoriteSaveFailed"), errorMessage(error));
		}
	};
	return { keys, saving, toggle };
}

export function ModelFavorite({
	name,
	selected,
	saving,
	onToggle,
}: {
	name: string;
	selected: boolean;
	saving: boolean;
	onToggle: () => void;
}) {
	const t = useT();
	const label = t(selected ? "picker.unfavorite" : "picker.favorite");
	return (
		<button
			type="button"
			className="picker-favorite"
			aria-label={name ? `${label} · ${name}` : label}
			title={label}
			aria-pressed={selected}
			disabled={saving}
			onClick={onToggle}
		>
			<Icon size={15}>
				<path
					fill={selected ? "currentColor" : "none"}
					d="M12 2.8 14.9 8.8 21.5 9.7 16.7 14.4 17.9 21 12 17.9 6.1 21 7.3 14.4 2.5 9.7 9.1 8.8Z"
				/>
			</Icon>
		</button>
	);
}
