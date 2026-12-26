import { useState } from "react";

import type { HarnessId } from "@shared/domain/harness";
import { sameDefaultModel } from "@shared/domain/agent-settings";
import { presentErrorText } from "../../../shared/lib/error-display";
import { needsScopeEntry } from "@shared/domain/model-scope";
import type { DefaultModel, ModelProviderConfig } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { CrossIcon } from "../../../shared/ui";
import { defaultModelName, providerOfDefault, type ListedBuiltinProvider } from "../lib/default-model";
import { DefaultCheckIcon } from "./icons";

/**
 * The one line that answers "what does a new session start with".
 *
 * pi keeps the answer in `settings.json`, not in the endpoint list, so it is
 * stated once above the providers rather than inferred from a highlighted row.
 * The reference is shown even when no listed provider owns it — a built-in
 * provider's model is a perfectly good default — and the open session can be
 * moved onto it without restarting anything.
 */
export function ProviderDefaultCard({
	harness,
	config,
	builtinProviders = [],
	busy,
	sessionModel,
	offered,
	onApply,
	onChoose,
}: {
	harness?: HarnessId;
	config: ModelProviderConfig;
	builtinProviders?: ListedBuiltinProvider[];
	busy: boolean;
	/** The open session's model, when a session is running. */
	sessionModel?: DefaultModel;
	/** Whether the running pi offers the default: it has the model and a key for it. */
	offered: boolean;
	onApply: (model: DefaultModel) => Promise<void>;
	onChoose: (model: DefaultModel | null) => void;
}) {
	const t = useT();
	const [applying, setApplying] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const model = config.defaultModel;
	const provider = providerOfDefault(config.providers, model, builtinProviders);
	const inUse = sameDefaultModel(sessionModel, model);
	const outsideScope =
		model && provider?.models.some((entry) => entry.id === model.id) && needsScopeEntry(config.enabledModels, model);
	const hint = outsideScope
		? "provider.defaultOutsideScope"
		: model && sessionModel && !offered && !inUse
			? "provider.defaultUnavailable"
			: null;

	const applyHere = async (target: DefaultModel) => {
		if (applying) return;
		setApplying(true);
		setError(null);
		try {
			await onApply(target);
		} catch (cause) {
			setError(presentErrorText(cause, harness));
		} finally {
			setApplying(false);
		}
	};

	return (
		<div className="provider-default" data-set={Boolean(model)}>
			<span className="provider-default-mark" aria-hidden="true">
				<DefaultCheckIcon size={14} checked={Boolean(model)} />
			</span>
			<div className="provider-default-main">
				<span className="provider-default-label">
					{t("provider.default")}
					{model ? <span className="provider-default-provider"> · {provider?.name || model.provider}</span> : null}
				</span>
				{model ? (
					<span className="provider-default-value">{defaultModelName(config.providers, model, builtinProviders)}</span>
				) : (
					<span className="provider-default-value" data-empty="true">
						{t("provider.defaultNone")}
					</span>
				)}
				{hint ? <span className="provider-default-hint">{t(hint)}</span> : null}
			</div>
			{model && outsideScope ? (
				<button className="text-button" disabled={busy || applying} onClick={() => onChoose(model)}>
					{t("provider.defaultEnable")}
				</button>
			) : null}
			{model && inUse ? <span className="provider-default-now">{t("provider.defaultInUse")}</span> : null}
			{model && offered && !inUse ? (
				<button className="text-button" disabled={busy || applying} onClick={() => void applyHere(model)}>
					{applying ? t("provider.defaultApplying") : t("provider.defaultUseHere")}
				</button>
			) : null}
			{model ? (
				<button
					className="mcp-action"
					disabled={busy}
					title={t("provider.defaultClear")}
					aria-label={t("provider.defaultClear")}
					onClick={() => onChoose(null)}
				>
					<CrossIcon />
				</button>
			) : null}
			{error ? <div className="workspace-error">{error}</div> : null}
		</div>
	);
}
