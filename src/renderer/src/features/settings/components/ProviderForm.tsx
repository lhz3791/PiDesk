import { useState } from "react";

import type { HarnessId } from "@shared/domain/harness";
import { presentErrorText } from "../../../shared/lib/error-display";
import type { ModelApi, ModelProviderInput, ModelProviderSummary } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import { useT, type MessageKey } from "../../../i18n";
import { CrossIcon } from "../../../shared/ui";
import { submitOnEnter } from "../../../shared/lib/submit-on-enter";
import {
	API_OPTIONS,
	draftFromModel,
	emptyModel,
	isTokenCount,
	mergeFetchedModels,
	modelInput,
	type ModelDraft,
} from "../lib/provider-form";

/** A provider key becomes part of every model id, so it stays a plain identifier. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const API_LABELS: Record<ModelApi, MessageKey> = {
	"openai-completions": "provider.apiOpenaiCompletions",
	"openai-responses": "provider.apiOpenaiResponses",
	"anthropic-messages": "provider.apiAnthropic",
	"google-generative-ai": "provider.apiGoogle",
};

/**
 * The add/edit form for one model provider.
 *
 * The form edits the fields `models.json` needs to describe a compatible
 * endpoint; everything else in the entry (`cost`, `compat`, `thinkingLevelMap`,
 * `modelOverrides`, …) is kept by the main process when it writes the file back.
 * The API key is the one field with a second home: a literal key is stored in
 * `auth.json`, while `$NAME` and `!command` values stay in the document.
 */
export function ProviderForm({
	provider,
	harness,
	onCancel,
	onSaved,
}: {
	provider?: ModelProviderSummary;
	harness: HarnessId;
	onCancel: () => void;
	onSaved: (config: Awaited<ReturnType<typeof window.pi.saveModelProvider>>) => void;
}) {
	const t = useT();
	const runtimeMissing = usePiStore((state) => state.runtimeMissing);
	const [id, setId] = useState(provider?.id ?? "");
	const [name, setName] = useState(provider?.name ?? "");
	const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
	// Listing is not part of the chat protocols, so an endpoint that serves its
	// catalog under another prefix is handled by this URL instead of a code path
	// per provider. It is only needed while fetching and is never saved.
	const [catalogUrl, setCatalogUrl] = useState("");
	const [api, setApi] = useState<ModelApi>(provider?.api ?? "openai-completions");
	const [apiKey, setApiKey] = useState("");
	const [authHeader, setAuthHeader] = useState(provider?.authHeader ?? false);
	const [models, setModels] = useState<ModelDraft[]>(
		provider?.models.length ? provider.models.map(draftFromModel) : [emptyModel()],
	);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [fetching, setFetching] = useState(false);
	const [fetchNote, setFetchNote] = useState<string | null>(null);

	const patchModel = (index: number, patch: Partial<ModelDraft>) =>
		setModels((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));

	// An Anthropic-shaped relay usually wants its key in `Authorization: Bearer`
	// rather than `x-api-key`; the switch follows the protocol the user picked
	// until they set it themselves.
	const [authHeaderTouched, setAuthHeaderTouched] = useState(Boolean(provider));
	const chooseApi = (next: ModelApi) => {
		setApi(next);
		if (!authHeaderTouched) setAuthHeader(next === "anthropic-messages");
	};
	const chooseAuthHeader = (next: boolean) => {
		setAuthHeaderTouched(true);
		setAuthHeader(next);
	};

	// The endpoint usually knows its own models better than the user does; the
	// fetch fills the rows from its listing, keeping whatever was already edited.
	// The key typed here (if any) travels with the request so a new provider can
	// be fetched before its first save. The note under the rows counts what the
	// listing added and what was left out.
	const fetchModels = async () => {
		if (busy || fetching) return;
		if (!/^https?:\/\//i.test(baseUrl.trim())) return setError(t("provider.badBaseUrl"));
		if (catalogUrl.trim() && !/^https?:\/\//i.test(catalogUrl.trim())) return setError(t("provider.badCatalogUrl"));
		setFetching(true);
		setError(null);
		setFetchNote(null);
		try {
			const catalog = await window.pi.fetchProviderModels(
				{
					...(provider ? { providerId: provider.id } : {}),
					baseUrl: baseUrl.trim(),
					api,
					authHeader,
					...(catalogUrl.trim() ? { catalogUrl: catalogUrl.trim() } : {}),
					...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
				},
				harness,
			);
			setModels((rows) => mergeFetchedModels(rows, catalog.models));
			const summary = t("provider.fetchedModels", { count: catalog.models.length });
			setFetchNote(
				catalog.skipped ? `${summary} ${t("provider.fetchedSkipped", { count: catalog.skipped })}` : summary,
			);
		} catch (cause) {
			setError(presentErrorText(cause));
		} finally {
			setFetching(false);
		}
	};

	const submit = async () => {
		if (busy) return;
		const trimmedId = id.trim();
		if (!trimmedId) return setError(t("provider.idRequired"));
		if (!ID.test(trimmedId)) return setError(t("provider.badId"));
		if (!/^https?:\/\//i.test(baseUrl.trim())) return setError(t("provider.badBaseUrl"));
		if (models.every((row) => !row.id.trim())) return setError(t("provider.modelsRequired"));
		if (models.some((row) => row.id.trim() && (!isTokenCount(row.contextWindow) || !isTokenCount(row.maxTokens)))) {
			return setError(t("provider.badNumbers"));
		}
		const parsed = models.map(modelInput).filter((model) => model !== null);
		if (parsed.length !== models.filter((row) => row.id.trim()).length) return setError(t("provider.modelIdRequired"));
		const duplicate = parsed.find((model, index) => parsed.findIndex((other) => other.id === model.id) !== index);
		if (duplicate) return setError(t("provider.duplicateModel", { id: duplicate.id }));

		const input: ModelProviderInput = {
			...(provider ? { previousId: provider.id } : {}),
			id: trimmedId,
			baseUrl: baseUrl.trim(),
			api,
			authHeader,
			models: parsed,
			...(name.trim() ? { name: name.trim() } : {}),
			...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
		};
		setBusy(true);
		setError(null);
		try {
			onSaved(await window.pi.saveModelProvider(input, harness));
		} catch (cause) {
			setError(presentErrorText(cause));
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<div className="dialog-body mcp-form">
				<div className="provider-identity">
					<label className="mcp-field">
						<span>{t("provider.id")}</span>
						<input
							autoFocus
							spellCheck={false}
							value={id}
							placeholder={t("provider.idPlaceholder")}
							onChange={(event) => {
								setId(event.target.value);
								setError(null);
							}}
							onKeyDown={submitOnEnter(() => void submit())}
						/>
					</label>
					<label className="mcp-field">
						<span>{t("provider.name")}</span>
						<input
							spellCheck={false}
							value={name}
							placeholder={t("provider.namePlaceholder")}
							onChange={(event) => setName(event.target.value)}
							onKeyDown={submitOnEnter(() => void submit())}
						/>
					</label>
				</div>
				<label className="mcp-field">
					<span>{t("provider.baseUrl")}</span>
					<input
						spellCheck={false}
						value={baseUrl}
						placeholder={t("provider.baseUrlPlaceholder")}
						onChange={(event) => {
							setBaseUrl(event.target.value);
							setError(null);
						}}
						onKeyDown={submitOnEnter(() => void submit())}
					/>
				</label>
				<label className="mcp-field">
					<span>{t("provider.catalogUrl")}</span>
					<input
						spellCheck={false}
						value={catalogUrl}
						placeholder={t("provider.catalogUrlPlaceholder")}
						onChange={(event) => {
							setCatalogUrl(event.target.value);
							setError(null);
						}}
						onKeyDown={submitOnEnter(() => void submit())}
					/>
					<span className="mcp-hint">{t("provider.catalogUrlHint")}</span>
				</label>
				<div className="mcp-field">
					<span>{t("provider.api")}</span>
					<div className="provider-apis">
						{API_OPTIONS.map((option) => (
							<button
								key={option}
								type="button"
								aria-pressed={api === option}
								data-active={api === option}
								onClick={() => chooseApi(option)}
							>
								{t(API_LABELS[option])}
							</button>
						))}
					</div>
				</div>
				<label className="mcp-field">
					<span>{t("provider.apiKey")}</span>
					<input
						spellCheck={false}
						type="password"
						value={apiKey}
						placeholder={provider?.hasKey ? t("provider.keepKey") : t("provider.apiKeyPlaceholder")}
						onChange={(event) => {
							setApiKey(event.target.value);
							setError(null);
						}}
						onKeyDown={submitOnEnter(() => void submit())}
					/>
					{provider?.hasKey ? null : <span className="mcp-hint">{t("provider.apiKeyEnv")}</span>}
				</label>
				<div className="mcp-field">
					<span>{t("provider.authHeader")}</span>
					<div className="settings-choices">
						<button
							type="button"
							aria-pressed={!authHeader}
							data-active={!authHeader}
							onClick={() => chooseAuthHeader(false)}
						>
							{t("provider.authHeaderDefault")}
						</button>
						<button
							type="button"
							aria-pressed={authHeader}
							data-active={authHeader}
							onClick={() => chooseAuthHeader(true)}
						>
							{t("provider.authHeaderBearer")}
						</button>
					</div>
					<span className="mcp-hint">{t("provider.authHeaderHint")}</span>
				</div>

				<div className="mcp-field">
					<span>{t("provider.models")}</span>
					<div className="provider-models">
						{models.map((row, index) => (
							<div className="provider-model" key={index}>
								<div className="provider-model-grid">
									<label className="provider-model-field">
										<span>{t("provider.modelId")}</span>
										<input
											spellCheck={false}
											value={row.id}
											placeholder={t("provider.modelIdPlaceholder")}
											aria-label={t("provider.modelId")}
											onChange={(event) => patchModel(index, { id: event.target.value })}
											onKeyDown={submitOnEnter(() => void submit())}
										/>
									</label>
									<label className="provider-model-field">
										<span>{t("provider.modelName")}</span>
										<input
											spellCheck={false}
											value={row.name}
											placeholder={t("provider.modelNamePlaceholder")}
											aria-label={t("provider.modelName")}
											onChange={(event) => patchModel(index, { name: event.target.value })}
											onKeyDown={submitOnEnter(() => void submit())}
										/>
									</label>
									<label className="provider-model-field">
										<span>{t("provider.modelContext")}</span>
										<input
											inputMode="numeric"
											value={row.contextWindow}
											placeholder="128000"
											onChange={(event) => patchModel(index, { contextWindow: event.target.value })}
										/>
									</label>
									<label className="provider-model-field">
										<span>{t("provider.modelMaxTokens")}</span>
										<input
											inputMode="numeric"
											value={row.maxTokens}
											placeholder="16384"
											onChange={(event) => patchModel(index, { maxTokens: event.target.value })}
										/>
									</label>
								</div>
								<div className="provider-model-meta">
									<div className="provider-model-flags">
										<label className="provider-check">
											<input
												type="checkbox"
												checked={row.reasoning}
												onChange={(event) => patchModel(index, { reasoning: event.target.checked })}
											/>
											<span>{t("provider.modelReasoning")}</span>
										</label>
										<label className="provider-check">
											<input
												type="checkbox"
												checked={row.image}
												onChange={(event) => patchModel(index, { image: event.target.checked })}
											/>
											<span>{t("provider.modelInput")}</span>
										</label>
									</div>
									{row.source ? (
										<span className="provider-model-source" data-source={row.source}>
											{t(row.source === "catalog" ? "provider.sourceCatalog" : "provider.sourceEndpoint")}
										</span>
									) : null}
									<button
										type="button"
										className="provider-model-remove"
										disabled={models.length === 1}
										title={t("provider.removeModel")}
										aria-label={t("provider.removeModel")}
										onClick={() => setModels((rows) => rows.filter((_, at) => at !== index))}
									>
										<CrossIcon size={15} />
									</button>
								</div>
							</div>
						))}
					</div>
					<div className="provider-model-actions">
						<button
							type="button"
							className="text-button"
							disabled={busy || fetching}
							onClick={() => void fetchModels()}
						>
							{fetching ? t("provider.fetchingModels") : t("provider.fetchModels")}
						</button>
						<button type="button" className="text-button" onClick={() => setModels((rows) => [...rows, emptyModel()])}>
							{t("provider.addModel")}
						</button>
						<span className="mcp-hint">{fetchNote ?? t("provider.modelHint")}</span>
					</div>
				</div>

				{error ? <div className="workspace-error">{error}</div> : null}
				<div className="mcp-note">{t(runtimeMissing ? "provider.restartNoteOffline" : "provider.restartNote")}</div>
			</div>
			<div className="dialog-footer">
				<button className="text-button" onClick={onCancel} disabled={busy}>
					{t("provider.cancel")}
				</button>
				<button className="primary" onClick={() => void submit()} disabled={busy || fetching}>
					{busy ? t("provider.saving") : t("provider.save")}
				</button>
			</div>
		</>
	);
}
