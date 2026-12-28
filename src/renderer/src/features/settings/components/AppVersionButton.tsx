import { useEffect, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import { presentError } from "../../../shared/lib/error-display";
import type { AppUpdateCheckResult } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useT, type MessageKey } from "../../../i18n";
import { RefreshIcon } from "../../../shared/ui";
import { sessionsIdle } from "../lib/kernel-idle";

type Busy = "update.checking" | "update.installing" | "update.restarting" | "restart";

interface Feedback {
	message: MessageKey;
	detail?: string;
}

/** The gear stays mounted when the popover closes, so it owns the startup
 * check, the update indicator and any installation in progress. */
export function useAppUpdate() {
	const t = useT();
	const [available, setAvailable] = useState<AppUpdateCheckResult | null>(null);
	const [busy, setBusy] = useState<Busy | null>(null);
	const [feedback, setFeedback] = useState<Feedback | null>(null);
	const manualCheck = useRef(false);

	useEffect(() => {
		let cancelled = false;
		void window.pi
			.checkAppUpdate()
			.then((result) => {
				// A slow startup response must not overwrite a newer manual check.
				if (!cancelled && !manualCheck.current && result.status === "available") setAvailable(result);
			})
			.catch(() => {
				// Startup is best effort. A manual check reports the error inline.
			});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		if (!feedback) return;
		const timer = setTimeout(() => setFeedback(null), feedback.message === "update.upToDate" ? 2000 : 4000);
		return () => clearTimeout(timer);
	}, [feedback]);

	const check = async () => {
		manualCheck.current = true;
		setBusy("update.checking");
		const result = await window.pi.checkAppUpdate();
		if (result.status === "available") {
			setAvailable(result);
		} else {
			const messages = {
				"up-to-date": "update.upToDate",
				unconfigured: "update.unconfigured",
				unsupported: "update.unsupported",
			} as const;
			setFeedback({ message: messages[result.status] });
		}
		setBusy(null);
	};

	const install = async () => {
		setBusy("update.installing");
		const outcome = await window.pi.installAppUpdate();
		if (!outcome.ok) {
			if (outcome.code === "busy") setFeedback({ message: "update.busy" });
			else if (outcome.code === "unsupported") setFeedback({ message: "update.unsupported" });
			else setFeedback({ message: "update.failed", detail: outcome.error });
			setBusy(null);
			return;
		}
		setAvailable(null);
		setBusy("update.restarting");
		await new Promise((resolve) => setTimeout(resolve, 600));
		await window.pi.restartForUpdate();
	};

	const activate = async (action: "update" | "restart") => {
		if (busy) return;
		setFeedback(null);
		try {
			if (action === "restart") {
				setBusy("restart");
				await window.pi.restartForUpdate();
			} else if (available) await install();
			else await check();
		} catch (cause) {
			setBusy(null);
			if (action === "restart") usePiStore.getState().pushNotice("error", t("app.restartFailed"), errorMessage(cause));
			else setFeedback({ message: "update.failed", detail: presentError(errorMessage(cause))?.message });
		}
	};

	return {
		available: available ? t("update.available", { version: available.latest ?? "?" }) : null,
		busy,
		feedback,
		activate,
	};
}

export function RestartAppButton({
	update,
	installing,
}: {
	update: ReturnType<typeof useAppUpdate>;
	installing: boolean;
}) {
	const t = useT();
	const idle = usePiStore(sessionsIdle);
	const restarting = update.busy === "restart";
	return (
		<button
			type="button"
			className="settings-link"
			disabled={!idle || installing || update.busy !== null}
			aria-busy={restarting}
			title={t(!idle || installing ? "app.restartBusy" : "app.restartHint")}
			onClick={() => void update.activate("restart")}
		>
			<span className="settings-link-icon">
				<RefreshIcon />
			</span>
			<span className="settings-link-name">{t(restarting ? "update.restarting" : "app.restart")}</span>
		</button>
	);
}

export function AppVersionButton({ version, update }: { version?: string; update: ReturnType<typeof useAppUpdate> }) {
	const t = useT();
	const { available, busy, feedback, activate } = update;
	const progress = busy === "restart" ? null : busy;
	const label = t(progress ?? feedback?.message ?? (available ? "update.installNow" : "update.check"));
	const hint = available && !busy && !feedback ? `${available} · ${t("update.install")}` : undefined;
	const appVersion = t("update.appVersion", { version: version ?? "…" });

	return (
		<div className="settings-version">
			<span className="settings-version-label" title={appVersion}>
				{appVersion}
			</span>
			<button
				type="button"
				className="settings-update"
				disabled={busy !== null || feedback !== null}
				aria-live="polite"
				aria-busy={progress !== null}
				title={feedback ? (feedback.detail ?? label) : hint}
				aria-label={hint ? `${label} · ${hint}` : undefined}
				onClick={() => void activate("update")}
			>
				{label}
			</button>
		</div>
	);
}
