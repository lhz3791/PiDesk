import { memo } from "react";

import { needsScopeEntry } from "@shared/domain/model-scope";
import type { DefaultModel, ModelProviderSummary } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { CheckIcon, ChevronRightIcon, CrossIcon, PencilIcon, TrashIcon } from "../../../shared/ui";
import { formatTokenCount } from "../../usage";
import { isDefaultModel, modelLabel, providerLabel, type ListedBuiltinProvider } from "../lib/default-model";
import { DefaultCheckIcon } from "./icons";

/**
 * One provider and the models it serves.
 *
 * The endpoint stays a single row — its protocol, address and key state are what
 * a broken entry needs to show — and the models fold out under it, because the
 * default is a property of a model, not of the endpoint. The check on each model
 * row is the whole action: pressing it writes pi's default, pressing the checked
 * one takes it back.
 */
export const ProviderRow = memo(function ProviderRow({
	provider,
	defaultModel,
	enabledModels,
	expanded,
	busy,
	pendingDelete,
	onToggle,
	onEdit,
	onAskDelete,
	onConfirmDelete,
	onCancelDelete,
	onChoose,
}: {
	provider: ModelProviderSummary | ListedBuiltinProvider;
	defaultModel?: DefaultModel;
	enabledModels?: string[];
	expanded: boolean;
	busy: boolean;
	pendingDelete: boolean;
	onToggle: () => void;
	/** Only custom providers can be edited here. */
	onEdit?: () => void;
	onAskDelete?: () => void;
	onConfirmDelete?: () => void;
	onCancelDelete?: () => void;
	onChoose: (model: DefaultModel | null) => void;
}) {
	const t = useT();
	const credential =
		"hasKey" in provider
			? t(provider.hasKey ? "provider.key" : "provider.noKey")
			: provider.auth
				? t(provider.auth === "oauth" ? "provider.authOauth" : "provider.authApiKey")
				: null;
	const detail = [provider.api, provider.baseUrl].filter(Boolean).join(" · ");

	return (
		<div className="provider-entry" data-expanded={expanded}>
			<div className="mcp-server">
				<button
					className="provider-disclosure"
					aria-expanded={expanded}
					disabled={!provider.models.length}
					title={t("provider.modelsToggle")}
					aria-label={t("provider.modelsToggle")}
					onClick={onToggle}
				>
					<ChevronRightIcon size={11} />
				</button>
				<div className="mcp-server-main">
					<span className="mcp-server-name">{providerLabel(provider)}</span>
					{detail ? <span className="mcp-server-detail">{detail}</span> : null}
				</div>
				{credential ? (
					<span className="mcp-server-kind" data-has-key={"hasKey" in provider ? provider.hasKey : true}>
						{credential}
					</span>
				) : null}
				<span className="mcp-server-kind">
					{provider.models.length === 1
						? t("provider.oneModel")
						: t("provider.modelCount", { count: provider.models.length })}
				</span>
				{onEdit || onAskDelete ? (
					<span className="mcp-server-actions">
						{pendingDelete ? (
							<>
								<button
									className="mcp-action"
									data-variant="danger"
									disabled={busy}
									title={t("provider.confirm")}
									aria-label={t("provider.confirm")}
									onClick={() => onConfirmDelete?.()}
								>
									<CheckIcon />
								</button>
								<button
									className="mcp-action"
									disabled={busy}
									title={t("provider.cancel")}
									aria-label={t("provider.cancel")}
									onClick={() => onCancelDelete?.()}
								>
									<CrossIcon />
								</button>
							</>
						) : (
							<>
								{onEdit ? (
									<button
										className="mcp-action"
										disabled={busy}
										title={t("provider.edit")}
										aria-label={t("provider.edit")}
										onClick={onEdit}
									>
										<PencilIcon />
									</button>
								) : null}
								{onAskDelete ? (
									<button
										className="mcp-action"
										disabled={busy}
										title={t("provider.delete")}
										aria-label={t("provider.delete")}
										onClick={onAskDelete}
									>
										<TrashIcon />
									</button>
								) : null}
							</>
						)}
					</span>
				) : null}
			</div>
			{expanded ? (
				<div className="provider-model-rows">
					{provider.models.map((model) => {
						const chosen = isDefaultModel(defaultModel, provider.id, model.id);
						const label = chosen
							? t("provider.defaultUnset")
							: needsScopeEntry(enabledModels, { provider: provider.id, id: model.id })
								? t("provider.defaultSetAndEnable")
								: t("provider.defaultSet");
						return (
							<div key={model.id} className="provider-model-row" data-default={chosen}>
								<button
									className="provider-default-toggle"
									role="checkbox"
									aria-checked={chosen}
									disabled={busy || !model.id}
									title={label}
									aria-label={`${label} · ${modelLabel(model)}`}
									onClick={() => onChoose(chosen ? null : { provider: provider.id, id: model.id })}
								>
									<DefaultCheckIcon checked={chosen} />
								</button>
								<div className="provider-model-info">
									<span className="provider-model-title">{modelLabel(model)}</span>
									<span className="provider-model-specs">
										<span className="provider-model-key">{model.id}</span>
										{model.contextWindow ? (
											<span>{t("provider.modelContextShort", { count: formatTokenCount(model.contextWindow) })}</span>
										) : null}
										{model.reasoning ? <span>{t("provider.modelReasoningShort")}</span> : null}
										{model.input.includes("image") ? <span>{t("provider.modelInputShort")}</span> : null}
									</span>
								</div>
								{chosen ? <span className="provider-default-tag">{t("provider.defaultTag")}</span> : null}
							</div>
						);
					})}
				</div>
			) : null}
		</div>
	);
});
