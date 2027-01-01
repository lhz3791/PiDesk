import { harnessDisplayName } from "@shared/domain/harness";
import type { KernelUpdate } from "@shared/protocol/types";
import { useState } from "react";
import { usePiStore } from "../../../app/store";
import { useUiStore } from "../../../app/settings-store";
import { useT } from "../../../i18n";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { CheckIcon, DialogBackdrop, FolderIcon, KernelLogin, RefreshIcon } from "../../../shared/ui";
import { DefaultKernel, formatHarnessVersion } from "./DefaultKernel";
import { KernelIcon } from "./icons";
import { canInstall } from "../lib/kernel-updates";
import type { useKernelUpdates } from "../lib/use-kernel-updates";

type Updates = ReturnType<typeof useKernelUpdates>;

function KernelRow({ row, updates, busy }: { row: KernelUpdate; updates: Updates; busy: boolean }) {
	const t = useT();
	const [added, setAdded] = useState(false);
	const [folder, setFolder] = useState<"idle" | "opening" | "failed">("idle");
	const { id } = row;
	const name = usePiStore((s) => harnessDisplayName(id, s.harnesses));
	const { state, manager } = updates;
	const adding = usePiStore((s) => s.addingKernel === id);
	const add = usePiStore((s) => s.addKernel);
	const error = usePiStore((s) => (s.kernelAddError?.id === id ? s.kernelAddError.reason : undefined));
	const outdated = usePiStore((s) => s.harnesses.some((h) => h.id === id && h.missingReason === "node-too-old"));
	const problem = outdated ? "node" : row.status === "missing" ? error : undefined;
	const installing = state.installing === id;
	const waiting = state.waiting.includes(id);
	const failed = state.failed.includes(id);
	const updated = state.installed.includes(id);
	const available = row.status === "available";
	const configLabel = t("kernel.openConfigFolder", { name });
	const openConfigFolder = async () => {
		setFolder("opening");
		try {
			await window.pi.openKernelConfigFolder(id);
			setFolder("idle");
		} catch {
			setFolder("failed");
		}
	};
	const install = async () => {
		const kernel = await add(id);
		if (kernel) {
			manager.added(kernel);
			setAdded(true);
		}
	};
	function action() {
		if (outdated) return null;
		if (adding) return t("kernel.adding");
		if (!state.rows.length && state.checking) return null;
		if (installing) return t("kernel.updating");
		if (waiting) return t("kernel.waiting");
		if (row.status === "missing") {
			return (
				<button
					className="text-button"
					disabled={busy}
					aria-label={t("kernel.add", { name })}
					onClick={() => void install()}
				>
					{t("kernel.install")}
				</button>
			);
		}
		if (canInstall(row))
			return (
				<button
					className="text-button"
					disabled={busy}
					aria-label={t("kernel.update", { name })}
					onClick={() => void manager.install(id)}
				>
					{t("kernel.updateNow")}
				</button>
			);
		if (updated || row.status === "current")
			return (
				<span className="kernel-current">
					<CheckIcon />
					{t(updated ? "kernel.installed" : added ? "kernel.added" : "kernel.current")}
				</span>
			);
		if (available) return t("kernel.external");
		return <span className={row.status === "failed" ? "workspace-error" : undefined}>{t(`kernel.${row.status}`)}</span>;
	}
	return (
		<div className="kernel-row">
			<div className="kernel-heading">
				<DefaultKernel row={row} name={name} disabled={outdated} />
				{row.status !== "missing" ? (
					<button
						className="kernel-config"
						type="button"
						disabled={folder === "opening"}
						aria-label={configLabel}
						title={row.configDir ? `${configLabel}\n${row.configDir}` : configLabel}
						onClick={() => void openConfigFolder()}
					>
						<FolderIcon size={15} open={folder === "opening"} />
					</button>
				) : null}
				<div className="kernel-action">{action()}</div>
			</div>
			{added && row.status !== "missing" ? (
				<div className="kernel-hint" role="status">
					{t("setup.installed", { name })}
					<KernelLogin id={id} />
				</div>
			) : null}
			{problem ? (
				<div className="workspace-error" role="alert">
					{t(`kernel.add.${problem}`)}
				</div>
			) : null}
			{failed ? (
				<div className="workspace-error" role="alert">
					{t("kernel.installFailed")}
				</div>
			) : null}
			{available && row.method === "codex" && !row.automatic && !installing ? (
				<div className="kernel-hint">{t("kernel.daemon")}</div>
			) : null}
			{folder === "failed" && row.status !== "missing" ? (
				<div className="workspace-error" role="alert">
					{t("kernel.openFailed")}
					{row.configDir ? <code className="kernel-path">{row.configDir}</code> : null}
				</div>
			) : null}
		</div>
	);
}

export function KernelDialog({ updates, onClose }: { updates: Updates; onClose: () => void }) {
	const t = useT();
	const { state, manager, auto } = updates;
	const setAuto = useUiStore((s) => s.setAutoUpdateKernels);
	const [saving, setSaving] = useState(false);
	const [saveFailed, setSaveFailed] = useState(false);
	useEscapeToClose(onClose);
	const adding = usePiStore((s) => s.addingKernel);
	const busy = !!adding || state.checking || !!state.installing || !!state.waiting.length;
	// Local detection is enough to pick a default even if the registry is slow or offline.
	const harnesses = usePiStore((s) => s.harnesses);
	const rows: KernelUpdate[] = state.rows.length
		? state.rows
		: harnesses.flatMap((h): KernelUpdate[] => {
				if (h.id !== "pi" && h.id !== "opencode" && h.id !== "codex" && h.id !== "grok") return [];
				return [
					{
						id: h.id,
						current: formatHarnessVersion(h.version),
						status: h.available || h.missingReason === "node-too-old" ? "unknown" : "missing",
						method: "external",
						automatic: false,
					},
				];
			});
	const multiple = state.rows.filter((row) => canInstall(row)).length > 1;
	const toggle = async () => {
		setSaving(true);
		setSaveFailed(false);
		try {
			await setAuto(!auto);
		} catch {
			setSaveFailed(true);
		} finally {
			setSaving(false);
		}
	};
	return (
		<DialogBackdrop onDismiss={onClose}>
			<div className="dialog kernel-dialog" role="dialog" aria-modal="true" aria-label={t("kernel.title")}>
				<div className="dialog-header kernel-heading">
					<span className="kernel-title">
						<KernelIcon size={18} />
						{t("kernel.title")}
					</span>
					<label className="kernel-auto" title={t("kernel.schedule")}>
						{t("kernel.auto")}
						<button
							type="button"
							className="switch"
							role="switch"
							aria-label={t("kernel.auto")}
							aria-checked={auto}
							disabled={saving}
							onClick={() => void toggle()}
						/>
					</label>
				</div>
				<div className="dialog-body">
					{saveFailed ? <div className="workspace-error">{t("kernel.saveFailed")}</div> : null}
					<div aria-live="polite" role="group" aria-label={t("harness.default")}>
						{rows.map((row) => (
							<KernelRow key={row.id} row={row} updates={updates} busy={busy} />
						))}
						{state.checkFailed ? <div className="workspace-error">{t("kernel.failed")}</div> : null}
					</div>
					{state.installed.length ? <div className="kernel-hint">{t("kernel.restart")}</div> : null}
				</div>
				<div className="dialog-footer">
					<button className="text-button" disabled={busy} onClick={() => void manager.check(false)}>
						<RefreshIcon size={14} />
						{t(state.checking ? "update.checking" : "update.check")}
					</button>
					<button className="text-button" onClick={onClose}>
						{t("mcp.close")}
					</button>
					{state.waiting.length && !state.installing ? (
						<button className="primary" onClick={() => manager.cancel()}>
							{t("kernel.cancel")}
						</button>
					) : multiple && !busy ? (
						<button className="primary" onClick={() => void manager.install()}>
							{t("kernel.all")}
						</button>
					) : null}
				</div>
			</div>
		</DialogBackdrop>
	);
}
