import { useEffect, useState } from "react";

import type { HarnessId } from "@shared/domain/harness";
import { presentErrorText } from "../../../shared/lib/error-display";
import type {
	BuiltinProviderSummary,
	DefaultModel,
	ModelProviderConfig,
	ModelProviderSummary,
} from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { DialogBackdrop, PlusIcon, TabTrack } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { providerOfDefault, type ListedBuiltinProvider } from "../lib/default-model";
import { ProviderDefaultCard } from "./ProviderDefaultCard";
import { ProviderForm } from "./ProviderForm";
import { ProviderRow } from "./ProviderRow";

type ProviderTab = "custom" | "builtin";

/** Pi reports built-ins directly. Other CLIs expose them through session models. */
function buildEffectiveBuiltins(
	harness: HarnessId,
	builtinList: BuiltinProviderSummary[],
	customProviders: ModelProviderSummary[],
	models: ReturnType<typeof usePiStore.getState>["models"],
): ListedBuiltinProvider[] {
	if (harness === "pi") return builtinList;
	const customIds = new Set(customProviders.map((entry) => entry.id));
	const grouped = new Map<string, ListedBuiltinProvider>();
	for (const model of models) {
		if (customIds.has(model.provider)) continue;
		const existing = grouped.get(model.provider);
		const item = {
			id: model.id,
			name: model.name,
			reasoning: model.reasoning,
			input: model.input,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
		};
		if (existing) existing.models.push(item);
		else {
			grouped.set(model.provider, {
				id: model.provider,
				name: model.provider,
				baseUrl: "",
				api: model.api,
				models: [item],
			});
		}
	}
	return [...grouped.values()];
}

export function ProviderDialog({ onClose }: { onClose: () => void }) {
	const t = useT();
	const applyModelProviders = usePiStore((state) => state.applyModelProviders);
	const activeHarness = usePiStore((state) => state.activeHarness);
	const setModel = usePiStore((state) => state.setModel);
	const sessionModel = usePiStore((state) => state.session?.model);
	const models = usePiStore((state) => state.models);
	const runtimeMissing = usePiStore((state) => state.runtimeMissing);
	const [config, setConfig] = useState<ModelProviderConfig | null>(null);
	const [builtins, setBuiltins] = useState<BuiltinProviderSummary[]>([]);
	const [tab, setTab] = useState<ProviderTab>("custom");
	const [editing, setEditing] = useState<ModelProviderSummary | "new" | null>(null);
	const [expanded, setExpanded] = useState<string | null>(null);
	const [pendingDelete, setPendingDelete] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let cancelled = false;
		Promise.all([window.pi.listModelProviders(activeHarness), window.pi.listBuiltinProviders(activeHarness)]).then(
			([next, builtinList]) => {
				if (cancelled) return;
				setError(null);
				setConfig(next);
				setBuiltins(builtinList);
				const resolvedBuiltins = buildEffectiveBuiltins(
					activeHarness,
					builtinList,
					next.providers,
					usePiStore.getState().models,
				);
				// The provider that owns the default opens itself on its own tab: the
				// checked mark is the answer to the question the screen was opened with.
				const ownerCustom = providerOfDefault(next.providers, next.defaultModel);
				const ownerBuiltin = ownerCustom ? undefined : providerOfDefault([], next.defaultModel, resolvedBuiltins);
				const initialTab: ProviderTab = ownerBuiltin
					? "builtin"
					: ownerCustom || next.providers.length
						? "custom"
						: resolvedBuiltins.length
							? "builtin"
							: "custom";
				setTab(initialTab);
				setExpanded(ownerBuiltin?.id ?? ownerCustom?.id ?? next.providers[0]?.id ?? resolvedBuiltins[0]?.id ?? null);
			},
			(cause: unknown) => {
				if (!cancelled) setError(presentErrorText(cause, activeHarness));
			},
		);
		return () => {
			cancelled = true;
		};
	}, [activeHarness]);

	// Escape backs out of the form first, then out of the dialog; nothing closes
	// while a save is in flight.
	useEscapeToClose(() => (editing ? setEditing(null) : onClose()), { enabled: !busy });

	// Keep the dialog open while applying provider changes to the active CLI.
	const apply = async () => {
		try {
			if (usePiStore.getState().activeHarness === activeHarness) await applyModelProviders();
		} catch (cause) {
			setError(presentErrorText(cause, activeHarness));
		}
	};

	const switchTab = (next: ProviderTab) => {
		if (next === tab) return;
		setTab(next);
		setPendingDelete(null);
		const list = next === "custom" ? (config?.providers ?? []) : effectiveBuiltins;
		const owner = providerOfDefault(list, config?.defaultModel);
		setExpanded(owner?.id ?? list[0]?.id ?? null);
	};

	const remove = async (id: string) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			setConfig(await window.pi.deleteModelProvider(id, activeHarness));
			setPendingDelete(null);
			await apply();
		} catch (cause) {
			setError(presentErrorText(cause, activeHarness));
		} finally {
			setBusy(false);
		}
	};

	// The default is a settings write, not an endpoint change: the open session
	// keeps its model and its run, so nothing here restarts pi.
	const choose = async (model: DefaultModel | null) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			setConfig(await window.pi.setDefaultModel(model, activeHarness));
			if (model) setExpanded(model.provider);
		} catch (cause) {
			setError(presentErrorText(cause, activeHarness));
		} finally {
			setBusy(false);
		}
	};

	const customRows = config?.providers ?? [];
	// For ACP harnesses (e.g. OpenCode), surface live session models whose provider
	// isn't in the custom config as built-in providers so the two-tab UX stays identical.
	const effectiveBuiltins = buildEffectiveBuiltins(activeHarness, builtins, customRows, models);
	const rows = tab === "custom" ? customRows : effectiveBuiltins;

	return (
		<DialogBackdrop onDismiss={() => (busy ? undefined : editing ? setEditing(null) : onClose())}>
			<div className="dialog mcp-dialog provider-dialog">
				<div className="dialog-header">
					{editing === "new" ? t("provider.addTitle") : editing ? t("provider.editTitle") : t("provider.dialogTitle")}
				</div>
				{editing ? (
					<ProviderForm
						provider={editing === "new" ? undefined : editing}
						harness={activeHarness}
						onCancel={() => setEditing(null)}
						onSaved={(next) => {
							setConfig(next);
							setEditing(null);
							void apply();
						}}
					/>
				) : (
					<>
						{config ? (
							<TabTrack
								className="panel-tabs provider-tabs"
								activeKey={tab}
								role="tablist"
								aria-label={t("provider.dialogTitle")}
							>
								<button
									className="panel-tab"
									role="tab"
									data-active={tab === "custom"}
									aria-selected={tab === "custom"}
									onClick={() => switchTab("custom")}
								>
									{t("provider.tabCustom")}
								</button>
								<button
									className="panel-tab"
									role="tab"
									data-active={tab === "builtin"}
									aria-selected={tab === "builtin"}
									onClick={() => switchTab("builtin")}
								>
									{t("provider.tabBuiltin")}
								</button>
							</TabTrack>
						) : null}
						<div className="dialog-body">
							{config ? (
								<ProviderDefaultCard
									harness={activeHarness}
									config={config}
									builtinProviders={effectiveBuiltins}
									busy={busy}
									sessionModel={sessionModel}
									// Only offer switching to models the active CLI actually listed.
									offered={Boolean(
										config.defaultModel &&
										models.some(
											(entry) =>
												entry.provider === config.defaultModel?.provider && entry.id === config.defaultModel.id,
										),
									)}
									onApply={(model) => setModel(model.provider, model.id)}
									onChoose={choose}
								/>
							) : null}
							{config ? (
								rows.length ? (
									<div className="mcp-list provider-list">
										{rows.map((provider) => (
											<ProviderRow
												key={provider.id}
												provider={provider}
												defaultModel={config.defaultModel}
												enabledModels={config.enabledModels}
												expanded={expanded === provider.id}
												busy={busy}
												pendingDelete={pendingDelete === provider.id}
												onToggle={() => setExpanded((open) => (open === provider.id ? null : provider.id))}
												onEdit={tab === "custom" ? () => setEditing(provider as ModelProviderSummary) : undefined}
												onAskDelete={
													tab === "custom"
														? () => {
																setError(null);
																setPendingDelete(provider.id);
															}
														: undefined
												}
												onConfirmDelete={() => void remove(provider.id)}
												onCancelDelete={() => setPendingDelete(null)}
												onChoose={(model) => void choose(model)}
											/>
										))}
									</div>
								) : (
									<div className="mcp-empty">
										{tab === "custom"
											? t("provider.empty")
											: runtimeMissing
												? t("provider.builtinMissing")
												: t("provider.builtinEmpty")}
									</div>
								)
							) : error ? null : (
								<div className="mcp-empty">{t("provider.loading")}</div>
							)}
							{error ? <div className="workspace-error">{error}</div> : null}
							{pendingDelete ? <div className="mcp-note">{t("provider.deleteHint")}</div> : null}
						</div>
						<div className="dialog-footer">
							<button className="text-button" onClick={onClose}>
								{t("provider.close")}
							</button>
							{tab === "custom" ? (
								<button className="primary" disabled={!config || busy} onClick={() => setEditing("new")}>
									<PlusIcon />
									{t("provider.add")}
								</button>
							) : null}
						</div>
					</>
				)}
			</div>
		</DialogBackdrop>
	);
}
