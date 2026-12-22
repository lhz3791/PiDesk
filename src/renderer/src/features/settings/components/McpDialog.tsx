import { useEffect, useState } from "react";

import { presentErrorText } from "../../../shared/lib/error-display";
import type { McpConfig, McpServerSummary } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { CheckIcon, CrossIcon, DialogBackdrop, PencilIcon, PlusIcon, TrashIcon } from "../../../shared/ui";
import { describeServer } from "../lib/mcp-form";
import { McpServerForm } from "./McpServerForm";

/**
 * The MCP settings screen.
 *
 * Servers are listed with their connection label and a switch, so enabling one
 * is a single click; adding and editing open the form in the same dialog. The
 * list lives in the active agent's user-level `mcp.json`, which is why the path
 * is shown at the bottom. A server pi could not reach keeps its row — the user
 * has to be able to fix or disable it — but the row recedes and says why.
 */
export function McpDialog({ onClose }: { onClose: () => void }) {
	const t = useT();
	const problems = usePiStore((state) => state.mcpProblems);
	const activeHarness = usePiStore((state) => state.activeHarness);
	const isPi = activeHarness === "pi";
	const [config, setConfig] = useState<McpConfig | null>(null);
	const [editing, setEditing] = useState<McpServerSummary | "new" | null>(null);
	const [pendingDelete, setPendingDelete] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	// A disabled server is never probed, so a problem pi reported before the switch
	// was turned off no longer describes it.
	const rows = (config?.servers ?? []).map((server) => ({
		server,
		problem: server.enabled ? problems[server.name] : undefined,
	}));

	useEffect(() => {
		let cancelled = false;
		window.pi.listMcpServers(activeHarness).then(
			(next) => {
				if (!cancelled) {
					setError(null);
					setConfig(next);
				}
			},
			(cause: unknown) => {
				if (!cancelled) setError(presentErrorText(cause));
			},
		);
		return () => {
			cancelled = true;
		};
	}, [activeHarness]);

	// Escape backs out of the form first, then out of the dialog; nothing closes
	// while a save is in flight.
	useEscapeToClose(() => (editing ? setEditing(null) : onClose()), { enabled: !busy });

	const toggle = async (server: McpServerSummary) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			setConfig(await window.pi.setMcpServerEnabled(server.name, !server.enabled, activeHarness));
		} catch (cause) {
			setError(presentErrorText(cause));
		} finally {
			setBusy(false);
		}
	};

	const remove = async (name: string) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			setConfig(await window.pi.deleteMcpServer(name, activeHarness));
			setPendingDelete(null);
		} catch (cause) {
			setError(presentErrorText(cause));
		} finally {
			setBusy(false);
		}
	};

	return (
		<DialogBackdrop onDismiss={() => (busy ? undefined : editing ? setEditing(null) : onClose())}>
			<div className="dialog mcp-dialog">
				<div className="dialog-header">
					{editing === "new" ? t("mcp.addTitle") : editing ? t("mcp.editTitle") : t("mcp.dialogTitle")}
				</div>
				{editing ? (
					<McpServerForm
						server={editing === "new" ? undefined : editing}
						harness={activeHarness}
						onCancel={() => setEditing(null)}
						onSaved={(next) => {
							setConfig(next);
							setEditing(null);
						}}
					/>
				) : (
					<>
						<div className="dialog-body">
							{config ? (
								config.servers.length ? (
									<div className="mcp-list">
										{rows.map(({ server, problem }) => (
											<div
												key={server.name}
												className="mcp-server"
												data-enabled={server.enabled}
												data-unavailable={problem ? "true" : undefined}
												title={problem}
											>
												<button
													className="switch"
													role="switch"
													aria-checked={server.enabled}
													aria-label={server.enabled ? t("mcp.disable") : t("mcp.enable")}
													title={server.enabled ? t("mcp.disable") : t("mcp.enable")}
													disabled={busy}
													onClick={() => void toggle(server)}
												/>
												<div className="mcp-server-main">
													<span className="mcp-server-name">{server.name}</span>
													<span className="mcp-server-detail">{describeServer(server)}</span>
												</div>
												<span className="mcp-server-kind">{server.transport === "http" ? "HTTP" : "stdio"}</span>
												{problem ? (
													<span className="mcp-server-kind" data-unavailable="true" title={problem}>
														{t("mcp.unavailable")}
													</span>
												) : null}
												{isPi ? (
													<span className="mcp-server-kind" data-exposure={server.exposure}>
														{server.exposure}
													</span>
												) : null}
												<span className="mcp-server-actions">
													{pendingDelete === server.name ? (
														<>
															<button
																className="mcp-action"
																data-variant="danger"
																disabled={busy}
																title={t("mcp.confirm")}
																aria-label={t("mcp.confirm")}
																onClick={() => void remove(server.name)}
															>
																<CheckIcon />
															</button>
															<button
																className="mcp-action"
																disabled={busy}
																title={t("mcp.cancel")}
																aria-label={t("mcp.cancel")}
																onClick={() => setPendingDelete(null)}
															>
																<CrossIcon />
															</button>
														</>
													) : (
														<>
															<button
																className="mcp-action"
																disabled={busy}
																title={t("mcp.edit")}
																aria-label={t("mcp.edit")}
																onClick={() => setEditing(server)}
															>
																<PencilIcon />
															</button>
															<button
																className="mcp-action"
																disabled={busy}
																title={t("mcp.delete")}
																aria-label={t("mcp.delete")}
																onClick={() => {
																	setError(null);
																	setPendingDelete(server.name);
																}}
															>
																<TrashIcon />
															</button>
														</>
													)}
												</span>
											</div>
										))}
									</div>
								) : (
									<div className="mcp-empty">{t("mcp.empty")}</div>
								)
							) : error ? null : (
								<div className="mcp-empty">{t("mcp.loading")}</div>
							)}
							{error ? <div className="workspace-error">{error}</div> : null}
							{config ? (
								<div className="mcp-note" title={config.path}>
									{t("mcp.path", { path: config.path })}
								</div>
							) : null}
						</div>
						<div className="dialog-footer">
							<button className="text-button" onClick={onClose}>
								{t("mcp.close")}
							</button>
							<button className="primary" disabled={!config || busy} onClick={() => setEditing("new")}>
								<PlusIcon />
								{t("mcp.add")}
							</button>
						</div>
					</>
				)}
			</div>
		</DialogBackdrop>
	);
}
