import { useEffect, useRef, useState } from "react";

import { PI_AUTH_COMMAND, PI_INSTALL_COMMAND } from "@shared/domain/runtime";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { CheckIcon, CopyIcon, RefreshIcon } from "../../../shared/ui";

async function copyText(text: string): Promise<boolean> {
	try {
		if (window.pi?.copyText) {
			await window.pi.copyText(text);
			return true;
		}
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Fall through to report failure cleanly.
	}
	return false;
}

function CommandRow({ command, copyLabel, copiedLabel }: { command: string; copyLabel: string; copiedLabel: string }) {
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<number | undefined>(undefined);

	useEffect(() => () => window.clearTimeout(timerRef.current), []);

	const copy = async () => {
		if (!(await copyText(command))) return;
		setCopied(true);
		window.clearTimeout(timerRef.current);
		timerRef.current = window.setTimeout(() => setCopied(false), 1800);
	};

	return (
		<div className="setup-command">
			<code>{command}</code>
			<button
				type="button"
				className="setup-copy"
				data-copied={copied ? "true" : undefined}
				onClick={() => void copy()}
				aria-label={copied ? copiedLabel : copyLabel}
				title={copied ? copiedLabel : copyLabel}
			>
				{copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
				<span>{copied ? copiedLabel : copyLabel}</span>
			</button>
		</div>
	);
}

/** Presentational setup card, exported separately so SSR tests can assert every state. */
export function PiSetupGuideView({
	checking,
	checkFailed,
	onRetry,
	onOpenProviders,
}: {
	checking: boolean;
	checkFailed: boolean;
	onRetry: () => void;
	onOpenProviders: () => void;
}) {
	const t = useT();
	return (
		<section className="setup-guide" aria-label={t("setup.title")}>
			<div className="setup-header">
				<h2>{t("setup.title")}</h2>
				<p className="setup-lead">{t("setup.lead")}</p>
			</div>

			<ol className="setup-steps">
				<li className="setup-step">
					<span className="setup-step-num" aria-hidden="true">
						1
					</span>
					<div className="setup-step-body">
						<div className="setup-step-head">
							<h3>{t("setup.stepInstallTitle")}</h3>
							<span className="setup-step-hint">{t("setup.stepInstallHint")}</span>
						</div>
						<p>{t("setup.stepInstallBody")}</p>
						<CommandRow
							command={PI_INSTALL_COMMAND}
							copyLabel={t("setup.copyCommand")}
							copiedLabel={t("setup.copied")}
						/>
					</div>
				</li>

				<li className="setup-step">
					<span className="setup-step-num" aria-hidden="true">
						2
					</span>
					<div className="setup-step-body">
						<h3>{t("setup.stepAuthTitle")}</h3>
						<p>{t("setup.stepAuthBody")}</p>
						<CommandRow command={PI_AUTH_COMMAND} copyLabel={t("setup.copyCommand")} copiedLabel={t("setup.copied")} />
						<div className="setup-step-actions">
							<button type="button" className="text-button setup-link" onClick={onOpenProviders}>
								{t("setup.openProviders")}
							</button>
						</div>
					</div>
				</li>

				<li className="setup-step">
					<span className="setup-step-num" aria-hidden="true">
						3
					</span>
					<div className="setup-step-body">
						<h3>{t("setup.stepVerifyTitle")}</h3>
						<p>{t("setup.stepVerifyBody")}</p>
						<div className="setup-step-actions">
							<button type="button" className="primary setup-retry" disabled={checking} onClick={onRetry}>
								<RefreshIcon size={14} />
								{checking ? t("setup.checking") : t("setup.retry")}
							</button>
						</div>
						{checkFailed ? (
							<p className="setup-feedback" role="status">
								{t("setup.stillMissing")}
							</p>
						) : null}
					</div>
				</li>
			</ol>

			<p className="setup-offline-note">{t("setup.offlineNote")}</p>
		</section>
	);
}

/**
 * First-run setup card shown in place of the empty transcript when no local pi
 * CLI can be discovered. Keeps the user oriented with copyable commands, direct
 * access to custom provider settings, and an explicit re-check action.
 */
export function PiSetupGuide() {
	const checking = usePiStore((state) => state.checkingRuntime);
	const checkFailed = usePiStore((state) => state.runtimeCheckFailed);
	const retryRuntime = usePiStore((state) => state.retryRuntime);

	const openProviders = () => {
		if (typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent("pi:open-providers"));
		}
	};

	return (
		<PiSetupGuideView
			checking={checking}
			checkFailed={checkFailed}
			onRetry={() => void retryRuntime()}
			onOpenProviders={openProviders}
		/>
	);
}
