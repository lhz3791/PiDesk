import type { RemoteConfigPatch, RemoteStatus } from "@shared/protocol/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../../i18n";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { DialogBackdrop } from "../../../shared/ui";
import { PhoneIcon, QrPlaceholderIcon, RemoteIcon, UnlinkIcon } from "./icons";

function relayLabelKey(
	state: string,
): "remote.relayConnected" | "remote.relayConnecting" | "remote.relayError" | "remote.relayOffline" {
	if (state === "connected") return "remote.relayConnected";
	if (state === "connecting") return "remote.relayConnecting";
	if (state === "error") return "remote.relayError";
	return "remote.relayOffline";
}

function formatExpiry(expiresAt: number, now: number): number {
	return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

export async function applyRemoteConfig({
	patch,
	closeOnSuccess = false,
	configureRemote,
	setStatus,
	setError,
	onClose,
	onClosingChange,
	fallbackError,
}: {
	patch: RemoteConfigPatch;
	closeOnSuccess?: boolean;
	configureRemote: (patch: RemoteConfigPatch) => Promise<RemoteStatus>;
	setStatus: (status: RemoteStatus) => void;
	setError: (error: string | undefined) => void;
	onClose: () => void;
	onClosingChange?: (closing: boolean) => void;
	fallbackError: string;
}): Promise<boolean> {
	setError(undefined);
	if (closeOnSuccess) onClosingChange?.(true);
	try {
		const next = await configureRemote(patch);
		if (closeOnSuccess) {
			onClose();
			return true;
		}
		setStatus(next);
		return true;
	} catch (err) {
		if (closeOnSuccess) onClosingChange?.(false);
		setError(err instanceof Error ? err.message : fallbackError);
		return false;
	}
}

export function RemoteDialogBody({
	status,
	onClose,
	onConfigure,
	onCreatePairing,
	onRevoke,
	error,
}: {
	status: RemoteStatus | null;
	onClose: () => void;
	onConfigure: (patch: RemoteConfigPatch, options?: { closeOnSuccess?: boolean }) => Promise<void>;
	onCreatePairing: () => Promise<void>;
	onRevoke: (deviceId: string) => Promise<void>;
	error?: string;
}) {
	const t = useT();
	const [hostName, setHostName] = useState(status?.hostName ?? "");
	const [lanPort, setLanPort] = useState(String(status?.lanPort ?? 39450));
	const [relayUrl, setRelayUrl] = useState(status?.relayUrl ?? "");
	const [relaySecret, setRelaySecret] = useState("");
	const [saving, setSaving] = useState(false);
	const [copied, setCopied] = useState(false);
	const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const deviceStripRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!selectedDeviceId) return;
		const onPointerDown = (event: PointerEvent) => {
			if (!deviceStripRef.current?.contains(event.target as Node)) {
				setSelectedDeviceId(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [selectedDeviceId]);

	const pairingExpires = status?.pairing?.expiresAt;
	useEffect(() => {
		if (!pairingExpires) return;
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [pairingExpires]);

	const hasRelay = Boolean(status?.relayUrl.trim());
	const remaining = status?.pairing ? formatExpiry(status.pairing.expiresAt, now) : 0;

	const handleSave = async () => {
		setSaving(true);
		try {
			const portNum = Number.parseInt(lanPort, 10);
			const patch: RemoteConfigPatch = {
				hostName: hostName.trim(),
				lanPort: Number.isFinite(portNum) ? portNum : 39450,
				relayUrl: relayUrl.trim(),
			};
			if (relaySecret.trim()) patch.relaySecret = relaySecret.trim();
			await onConfigure(patch, { closeOnSuccess: true });
		} finally {
			setSaving(false);
		}
	};

	const copyUri = async (uri: string) => {
		try {
			await window.pi.copyText(uri);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1800);
		} catch {}
	};

	const activeByDevice = new Map<string, string>();
	for (const conn of status?.activeConnections ?? []) {
		if (!activeByDevice.has(conn.deviceId) || conn.transport === "lan") {
			activeByDevice.set(conn.deviceId, conn.transport);
		}
	}

	return (
		<div className="dialog remote-dialog" role="dialog" aria-modal="true" aria-labelledby="remote-dialog-title">
			<div className="dialog-header remote-header">
				<span className="remote-title">
					<span className="remote-title-icon" data-active={status?.enabled || undefined}>
						<RemoteIcon size={18} />
					</span>
					<span id="remote-dialog-title">{t("remote.title")}</span>
				</span>
				{status ? (
					<button
						type="button"
						className="switch"
						role="switch"
						aria-label={t("remote.enable")}
						aria-checked={status.enabled}
						onClick={() => void onConfigure({ enabled: !status.enabled })}
					/>
				) : null}
			</div>
			<div className="dialog-body remote-body">
				{status ? (
					<div className="remote-columns">
						<div className="remote-pane-qr">
							<div className="remote-status-list">
								<span className="remote-status-item">
									<span
										className="remote-status-dot"
										data-state={status.enabled && status.lanRunning ? "connected" : "offline"}
									/>
									<span>{status.enabled && status.lanRunning ? t("remote.lanRunning") : t("remote.lanStopped")}</span>
								</span>
								{hasRelay ? (
									<span className="remote-status-item">
										<span className="remote-status-dot" data-state={status.relayState} />
										<span>{t(relayLabelKey(status.relayState))}</span>
									</span>
								) : null}
							</div>
							<div className="remote-pair-box">
								{!status.enabled ? (
									<div className="remote-qr remote-qr-off">
										<QrPlaceholderIcon size={40} />
										<span>{t("remote.offHint")}</span>
									</div>
								) : status.pairing ? (
									<>
										<div
											className="remote-qr"
											aria-label={t("remote.pairTitle")}
											dangerouslySetInnerHTML={{ __html: status.pairing.svg }}
										/>
										<p className="remote-pair-caption">
											{t("remote.pairHint")} ·{" "}
											{remaining > 0 ? t("remote.pairExpires", { seconds: remaining }) : t("remote.pairExpired")}
										</p>
										<div className="remote-pair-actions">
											<button type="button" className="text-button" onClick={() => void copyUri(status.pairing!.uri)}>
												{copied ? t("remote.pairCopied") : t("remote.pairCopy")}
											</button>
											<button type="button" className="text-button" onClick={() => void onCreatePairing()}>
												{t("remote.pairRegenerate")}
											</button>
										</div>
									</>
								) : (
									<div className="remote-qr remote-qr-loading" aria-busy="true" />
								)}
							</div>
						</div>

						<div className="remote-pane-config">
							<label className="remote-field">
								<span>{t("remote.relayUrl")}</span>
								<input
									value={relayUrl}
									placeholder={t("remote.relayPlaceholder")}
									onChange={(e) => setRelayUrl(e.target.value)}
								/>
							</label>
							{hasRelay && status.relayError ? (
								<p className="remote-relay-error" role="alert">
									{status.relayError}
								</p>
							) : null}
							<label className="remote-field">
								<span>{t("remote.relaySecret")}</span>
								<input
									type="password"
									value={relaySecret}
									placeholder={
										status.hasRelaySecret ? t("remote.relaySecretSaved") : t("remote.relaySecretPlaceholder")
									}
									onChange={(e) => setRelaySecret(e.target.value)}
								/>
							</label>
							<div className="remote-grid">
								<label className="remote-field">
									<span>{t("remote.hostName")}</span>
									<input value={hostName} onChange={(e) => setHostName(e.target.value)} maxLength={80} />
								</label>
								<label className="remote-field">
									<span>{t("remote.lanPort")}</span>
									<input
										value={lanPort}
										inputMode="numeric"
										onChange={(e) => setLanPort(e.target.value.replace(/[^\d]/g, ""))}
									/>
								</label>
							</div>
							{status.lan.length ? (
								<div className="remote-meta">
									<span>{t("remote.lanAddress")}:</span>
									<code>{status.lan.join(", ")}</code>
								</div>
							) : null}
							<div className="remote-toggle-row">
								<span>{t("remote.keepAlive")}</span>
								<button
									type="button"
									className="switch"
									role="switch"
									aria-label={t("remote.keepAlive")}
									aria-checked={status.keepAliveInBackground}
									onClick={() => void onConfigure({ keepAliveInBackground: !status.keepAliveInBackground })}
								/>
							</div>
							{status.devices.length > 0 ? (
								<div className="remote-section">
									<div className="remote-devices-row" ref={deviceStripRef}>
										<h3>{t("remote.devicesTitle")}</h3>
										<div className="remote-device-strip" role="list">
											{status.devices.map((device) => {
												const transport = activeByDevice.get(device.deviceId);
												const online = Boolean(transport);
												const onlineText =
													transport === "lan"
														? t("remote.deviceOnlineLan")
														: transport
															? t("remote.deviceOnlineRelay")
															: t("remote.deviceOffline");
												const isSelected = selectedDeviceId === device.deviceId;
												const label = `${device.deviceName} · ${onlineText}`;
												return (
													<div key={device.deviceId} className="remote-device-item" role="listitem">
														<button
															type="button"
															className="remote-device-chip"
															data-online={online || undefined}
															data-selected={isSelected || undefined}
															aria-expanded={isSelected}
															aria-label={label}
															title={label}
															onClick={() => setSelectedDeviceId(isSelected ? null : device.deviceId)}
														>
															<PhoneIcon size={17} />
															{online ? <span className="remote-device-dot" aria-hidden="true" /> : null}
														</button>
														{isSelected ? (
															<div className="remote-device-popover" role="group" aria-label={device.deviceName}>
																<div className="remote-device-popover-meta">
																	<span className="remote-device-popover-name">{device.deviceName}</span>
																	<span className="remote-device-popover-status" data-online={online || undefined}>
																		{onlineText}
																	</span>
																</div>
																<button
																	type="button"
																	className="remote-device-unlink"
																	aria-label={t("remote.deviceRevoke")}
																	title={t("remote.deviceRevoke")}
																	onClick={() => {
																		setSelectedDeviceId(null);
																		void onRevoke(device.deviceId);
																	}}
																>
																	<UnlinkIcon size={16} />
																</button>
															</div>
														) : null}
													</div>
												);
											})}
										</div>
									</div>
								</div>
							) : null}
						</div>
					</div>
				) : null}
			</div>
			<div className="dialog-footer remote-footer">
				<div className="remote-footer-feedback">
					{error ? (
						<span className="remote-footer-error" role="alert" title={error}>
							{error}
						</span>
					) : null}
				</div>
				<div className="remote-footer-actions">
					<button type="button" className="text-button" onClick={onClose}>
						{t("remote.close")}
					</button>
					{status ? (
						<button type="button" className="primary" disabled={saving} onClick={() => void handleSave()}>
							{saving ? t("remote.saving") : t("remote.save")}
						</button>
					) : null}
				</div>
			</div>
		</div>
	);
}

export function RemoteDialog({ onClose }: { onClose: () => void }) {
	const t = useT();
	const [status, setStatus] = useState<RemoteStatus | null>(null);
	const [error, setError] = useState<string>();
	const pairingBusyRef = useRef(false);
	const closingRef = useRef(false);

	useEscapeToClose(onClose);

	useEffect(() => {
		let alive = true;
		void window.pi
			.getRemoteStatus()
			.then((next) => {
				if (alive && !closingRef.current) setStatus(next);
			})
			.catch((err) => {
				if (alive) setError(err instanceof Error ? err.message : t("remote.loadFailed"));
			});
		const unsub = window.pi.onRemoteChanged((next) => {
			if (alive && !closingRef.current) setStatus(next);
		});
		return () => {
			alive = false;
			unsub();
		};
	}, [t]);

	const onConfigure = useCallback(
		async (patch: RemoteConfigPatch, options?: { closeOnSuccess?: boolean }) => {
			await applyRemoteConfig({
				patch,
				closeOnSuccess: options?.closeOnSuccess,
				configureRemote: window.pi.configureRemote,
				setStatus,
				setError,
				onClose,
				onClosingChange: (closing) => {
					closingRef.current = closing;
				},
				fallbackError: t("remote.saveFailed"),
			});
		},
		[onClose, t],
	);

	const onCreatePairing = useCallback(async () => {
		if (pairingBusyRef.current) return;
		pairingBusyRef.current = true;
		setError(undefined);
		try {
			const pairing = await window.pi.createRemotePairing();
			setStatus((prev) => (prev ? { ...prev, pairing } : prev));
		} catch (err) {
			setError(err instanceof Error ? err.message : t("remote.saveFailed"));
		} finally {
			pairingBusyRef.current = false;
		}
	}, [t]);

	useEffect(() => {
		if (!status?.enabled || error || pairingBusyRef.current || closingRef.current) return;
		if (status.pairing && status.pairing.expiresAt > Date.now()) return;
		let alive = true;
		pairingBusyRef.current = true;
		void window.pi
			.createRemotePairing()
			.then((pairing) => {
				if (alive) setStatus((prev) => (prev ? { ...prev, pairing } : prev));
			})
			.catch((err) => {
				if (alive) setError(err instanceof Error ? err.message : t("remote.saveFailed"));
			})
			.finally(() => {
				pairingBusyRef.current = false;
			});
		return () => {
			alive = false;
		};
	}, [status?.enabled, status?.pairing, error, t]);

	const onRevoke = useCallback(
		async (deviceId: string) => {
			setError(undefined);
			try {
				const next = await window.pi.revokeRemoteDevice(deviceId);
				setStatus(next);
			} catch (err) {
				setError(err instanceof Error ? err.message : t("remote.saveFailed"));
			}
		},
		[t],
	);

	return (
		<DialogBackdrop onDismiss={onClose}>
			<RemoteDialogBody
				key={status ? `${status.hostId}-${status.hostName}-${status.lanPort}-${status.relayUrl}` : "loading"}
				status={status}
				onClose={onClose}
				onConfigure={onConfigure}
				onCreatePairing={onCreatePairing}
				onRevoke={onRevoke}
				error={error}
			/>
		</DialogBackdrop>
	);
}
