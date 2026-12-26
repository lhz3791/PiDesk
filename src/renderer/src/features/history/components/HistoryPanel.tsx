import { useEffect, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { SessionTreePayload } from "@shared/domain/session-tree";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { HistoryReport } from "./HistoryReport";

/**
 * The history tab of the session-details card: reads the stored tree when the tab
 * mounts and hands the outline to `HistoryReport`.
 *
 * The read outlives a card the user closed or a tab they switched away from, so
 * its answer is dropped instead of writing state into an unmounted panel.
 */
export function HistoryPanel({ onClose }: { onClose: () => void }) {
	const activePath = usePiStore((state) => state.activePath);
	const sessionKey = usePiStore((state) => state.activeSessionKey);
	return <SessionOutline key={JSON.stringify([sessionKey, activePath])} activePath={activePath} onClose={onClose} />;
}

function SessionOutline({ activePath, onClose }: { activePath?: string; onClose: () => void }) {
	const t = useT();
	const [tree, setTree] = useState<SessionTreePayload | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		window.pi.sessionTree(activePath).then(
			(payload) => {
				if (alive) setTree(payload);
			},
			(cause) => {
				if (alive) setError(errorMessage(cause));
			},
		);
		return () => {
			alive = false;
		};
	}, [activePath]);

	if (error) {
		return (
			<div className="history-empty" data-tone="error">
				<div>{t("history.failed")}</div>
				<div className="history-detail">{error}</div>
			</div>
		);
	}
	if (!tree) return <div className="history-empty">{t("history.loading")}</div>;
	if (tree.rows.length === 0) return <div className="history-empty">{t("history.empty")}</div>;
	return <HistoryReport tree={tree} onClose={onClose} />;
}
