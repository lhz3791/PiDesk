import { useEffect, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import { sessionUsageByModel, type SessionUsage } from "@shared/domain/usage";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { UsageReport } from "./UsageReport";

/**
 * The usage tab of the session-details card.
 *
 * pi's `get_session_stats` answers one total for the session, so a conversation
 * that switched models cannot say which model cost what. The entries behind that
 * total do carry the model and the token split; a live process answers from
 * memory and a stored file is parsed, so background and archived sessions work
 * too. The read starts when the tab mounts, and its answer is dropped once the
 * panel is gone.
 */
export function UsagePanel() {
	const t = useT();
	const activePath = usePiStore((state) => state.activePath);
	const [usage, setUsage] = useState<SessionUsage | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		window.pi.sessionUsage(activePath).then(
			(entries) => {
				if (alive) setUsage(sessionUsageByModel(entries));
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
			<div className="usage-empty" data-tone="error">
				<div>{t("usage.failed")}</div>
				<div className="usage-error-detail">{error}</div>
			</div>
		);
	}
	if (!usage) return <div className="usage-empty">{t("usage.loading")}</div>;
	if (usage.rows.length === 0) return <div className="usage-empty">{t("usage.empty")}</div>;
	return <UsageReport usage={usage} />;
}
