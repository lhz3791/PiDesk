import { useCallback, useEffect, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import { presentError } from "../../../shared/lib/error-display";
import type { AppUpdateCheckResult } from "@shared/protocol/types";

import { isMobileRemote } from "../../../app/bridge-mobile";
import { usePiStore } from "../../../app/store";
import { useT, type MessageKey } from "../../../i18n";
import { RefreshIcon } from "../../../shared/ui";
import { sessionsIdle } from "../lib/kernel-idle";

type Busy = "update.checking" | "update.installing" | "update.restarting" | "restart";

interface Feedback {
	message: MessageKey;
	detail?: string;
}

const DISMISSED_UPDATE_KEY = "pidesk.dismissedUpdateVersion";

function readDismissedVersion(): string | null {
	try {
		return typeof localStorage !== "undefined" ? localStorage.getItem(DISMISSED_UPDATE_KEY) : null;
	} catch {
		return null;
	}
}

function writeDismissedVersion(version: string) {
	try {
		if (typeof localStorage !== "undefined") localStorage.setItem(DISMISSED_UPDATE_KEY, version);
	} catch {
		// Private webviews may reject storage; dismissing still works for this session.
	}
}

/** The gear stays mounted when the popover closes, so it owns the startup
 * check, the update indicator, the release-notes dialog and any installation in progress. */
export function useAppUpdate(onDialogOpen?: () => void) {
	const t = useT();
	const [available, setAvailable] = useState<AppUpdateCheckResult | null>(null);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [busy, setBusy] = useState<Busy | null>(null);
	const [feedback, setFeedback] = useState<Feedback | null>(null);
	const manualCheck = useRef(false);
	const onDialogOpenRef = useRef(onDialogOpen);
	useEffect(() => {
		onDialogOpenRef.current = onDialogOpen;
	}, [onDialogOpen]);

	useEffect(() => {
		if (isMobileRemote()) return;
		let cancelled = false;
		void window.pi
			.checkAppUpdate()
			.then((result) => {
				// A slow startup response must not overwrite a newer manual check.
				if (!cancelled && !manualCheck.current && result.status === "available") {
					setAvailable(result);
					if (result.latest && readDismissedVersion() !== result.latest) {
						onDialogOpenRef.current?.();
						setDialogOpen(true);
					}
				}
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

	const openDialog = useCallback(() => {
		setFeedback(null);
		onDialogOpenRef.current?.();
		setDialogOpen(true);
	}, []);

	const closeDialog = useCallback(() => {
		if (available?.latest) writeDismissedVersion(available.latest);
		setDialogOpen(false);
	}, [available]);

	const check = async () => {
		manualCheck.current = true;
		setBusy("update.checking");
		const result = await window.pi.checkAppUpdate();
		if (result.status === "available") {
			setAvailable(result);
			onDialogOpenRef.current?.();
			setDialogOpen(true);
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
		if (busy) return;
		setFeedback(null);
		setBusy("update.installing");
		try {
			const outcome = await window.pi.installAppUpdate();
			if (!outcome.ok) {
				if (outcome.code === "busy") setFeedback({ message: "update.busy" });
				else if (outcome.code === "unsupported") setFeedback({ message: "update.unsupported" });
				else setFeedback({ message: "update.failed", detail: outcome.error });
				setBusy(null);
				return;
			}
			setBusy("update.restarting");
			await new Promise((resolve) => setTimeout(resolve, 600));
			await window.pi.restartForUpdate();
		} catch (cause) {
			setBusy(null);
			setFeedback({ message: "update.failed", detail: presentError(errorMessage(cause))?.message });
		}
	};

	const activate = async (action: "update" | "restart") => {
		if (busy) return;
		setFeedback(null);
		try {
			if (action === "restart") {
				setBusy("restart");
				await window.pi.restartForUpdate();
			} else if (available) {
				openDialog();
			} else {
				await check();
			}
		} catch (cause) {
			setBusy(null);
			if (action === "restart") usePiStore.getState().pushNotice("error", t("app.restartFailed"), errorMessage(cause));
			else setFeedback({ message: "update.failed", detail: presentError(errorMessage(cause))?.message });
		}
	};

	return {
		available: available ? t("update.available", { version: available.latest ?? "?" }) : null,
		release: available,
		dialogOpen,
		openDialog,
		closeDialog,
		busy,
		feedback,
		activate,
		install,
	};
}

type AppUpdateButtonState = Pick<ReturnType<typeof useAppUpdate>, "available" | "busy" | "feedback" | "activate">;

export function RestartAppButton({ update, installing }: { update: AppUpdateButtonState; installing: boolean }) {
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

export function AppVersionButton({ version, update }: { version?: string; update: AppUpdateButtonState }) {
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
