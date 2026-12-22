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
import { DialogBackdrop, PlusIcon } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { providerOfDefault } from "../lib/default-model";
import { ProviderDefaultCard } from "./ProviderDefaultCard";
import { ProviderForm } from "./ProviderForm";
import { ProviderRow } from "./ProviderRow";

type ProviderTab = "custom" | "builtin";

/**
 * The model-provider settings screen.
 *
 * Providers are split into two tabs because they come from two different files:
 * the custom endpoints of the active agent's `models.json` and the built-in
 * providers pi already knows whose credentials `pi auth` stores in `auth.json`
 * (an OAuth login is one). Mixing them into one list would suggest the form can
 * edit a built-in endpoint; the tabs keep each configuration's origin explicit.
 * The default model stays above both, since `settings.json` owns it once.
 * A saved endpoint restarts the open pi process because that is the only way pi
 * picks the file up; a default does not, since pi reads it on the next start.
 */
function buildEffectiveBuiltins(
	harness: HarnessId,
	builtinList: BuiltinProviderSummary[],
	customProviders: ModelProviderSummary[],
	models: ReturnType<typeof usePiStore.getState>["models"],
): BuiltinProviderSummary[] {
	if (harness === "pi") return builtinList;
	const customIds = new Set(customProviders.map((entry) => entry.id));
	const grouped = new Map<string, BuiltinProviderSummary>();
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
				auth: "api_key",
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

	// A save or delete changes what pi can talk to, so the open process is
	// replaced once the files are written. The dialog stays up: the user may be
	// adding a second provider.
	const apply = async () => {
		try {
			await applyModelProviders();
		} catch (cause) {
			setError(presentErrorText(cause));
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
			setError(presentErrorText(cause));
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
			setError(presentErrorText(cause));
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
							<div className="panel-tabs provider-tabs" role="tablist" aria-label={t("provider.dialogTitle")}>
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
							</div>
						) : null}
						<div className="dialog-body">
							{config ? (
								<ProviderDefaultCard
									config={config}
									builtinProviders={effectiveBuiltins}
									busy={busy}
									sessionModel={sessionModel}
									// pi only serves models it has a key for; the list is its own answer,
									// so a default it never loaded cannot be handed to this session.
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
												credentialLabel={
													tab === "builtin"
														? (provider as BuiltinProviderSummary).auth === "oauth"
															? t("provider.authOauth")
															: t("provider.authApiKey")
														: undefined
												}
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
											: activeHarness === "pi" && runtimeMissing
												? t("provider.builtinMissingPi")
												: t("provider.builtinEmpty")}
									</div>
								)
							) : error ? null : (
								<div className="mcp-empty">{t("provider.loading")}</div>
							)}
							{error ? <div className="workspace-error">{error}</div> : null}
							{pendingDelete ? <div className="mcp-note">{t("provider.deleteHint")}</div> : null}
							{config ? (
								<div className="mcp-note">{tab === "custom" ? config.path : t("provider.builtinNote")}</div>
							) : null}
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
