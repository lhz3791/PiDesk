import { useState } from "react";
import { harnessDisplayName } from "@shared/domain/harness";
import type { KernelId, ModelApi } from "@shared/protocol/types";
import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { presentErrorText } from "../../../shared/lib/error-display";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { DialogBackdrop, HarnessLogo, KernelLogin, RefreshIcon } from "../../../shared/ui";

export function SetupModel({ id, onBack, modal = false }: { id: KernelId; onBack: () => void; modal?: boolean }) {
	const t = useT();
	const start = usePiStore((s) => s.startKernel);
	const harnesses = usePiStore((s) => s.harnesses);
	const name = harnessDisplayName(id, harnesses);
	const version = harnesses.find((h) => h.id === id)?.version;
	const [busy, setBusy] = useState(false);
	const auth = usePiStore((s) => (s.kernelAuth?.id === id ? s.kernelAuth : undefined));
	const close = () => {
		if (!busy) onBack();
	};
	useEscapeToClose(close, { enabled: modal });
	const [error, setError] = useState("");
	const [saved, setSaved] = useState<string>();
	const [provider, setProvider] = useState("custom");
	const [api, setApi] = useState<ModelApi>(id === "codex" ? "openai-responses" : "openai-completions");
	const [url, setUrl] = useState("");
	const [key, setKey] = useState("");
	const [model, setModel] = useState("");

	async function begin(configure: boolean) {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			if (configure) {
				const name = provider.trim();
				const modelId = model.trim();
				if (key.trim().startsWith("!")) {
					setError(t("setup.literal"));
					return;
				}
				await window.pi.saveModelProvider(
					{
						id: name,
						previousId: saved,
						baseUrl: url.trim(),
						api,
						apiKey: key.trim(),
						models: [{ id: modelId, input: ["text"] }],
					},
					id,
				);
				// If setting the default or opening the session fails, retry the new entry only.
				setSaved(name);
				setKey("");
				await window.pi.setDefaultModel({ provider: name, id: modelId }, id);
			}
			if (!(await start(id))) {
				const next = usePiStore.getState().kernelAuth;
				const pending = next?.id === id && next !== auth;
				setError(t(pending ? (next.sessionKey ? "setup.codexPending" : "setup.loginPending") : "setup.startFailed"));
			}
		} catch (e) {
			setError(presentErrorText(e, id));
		} finally {
			setBusy(false);
		}
	}
	const title = t(auth?.sessionKey ? "setup.codexSignIn" : auth ? "setup.loginRequired" : "setup.configure");
	const content = (
		<section
			className="setup-guide"
			role={modal ? "dialog" : undefined}
			aria-modal={modal || undefined}
			aria-label={title}
		>
			<div className="setup-line">
				<HarnessLogo harness={id} size={19} />
				<strong>{name}</strong>
				<span className="kernel-version">{version}</span>
				<button className="text-button" disabled={busy} onClick={onBack}>
					{t(modal ? "mcp.close" : "setup.back")}
				</button>
			</div>
			<div className="setup-header">
				<h2>{title}</h2>
				<p className="setup-lead">
					{t(auth?.sessionKey ? "setup.codexDraft" : auth ? "setup.installed" : "setup.default", { name })}
				</p>
			</div>
			<KernelLogin id={id} />
			<div className="setup-line">
				<button type="button" className="primary setup-retry" disabled={busy} onClick={() => void begin(false)}>
					{t(busy ? "setup.starting" : auth ? "setup.loginRetry" : "setup.existing")}
				</button>
			</div>
			{error ? (
				<p className="setup-feedback" role="alert">
					{error}
				</p>
			) : null}
			{auth?.sessionKey ? null : (
				<details className="setup-custom" open={id !== "grok" && id !== "codex"}>
					<summary>{t("setup.custom")}</summary>
					<form
						onSubmit={(event) => {
							event.preventDefault();
							void begin(true);
						}}
					>
						<fieldset className="setup-fields" disabled={busy}>
							<label>
								{t("provider.id")}
								<input required value={provider} onChange={(e) => setProvider(e.target.value)} />
							</label>
							<label>
								{t("provider.api")}
								<select value={api} disabled={id === "codex"} onChange={(e) => setApi(e.target.value as ModelApi)}>
									{id !== "codex" ? (
										<option value="openai-completions">{t("provider.apiOpenaiCompletions")}</option>
									) : null}
									<option value="openai-responses">{t("provider.apiOpenaiResponses")}</option>
									{id !== "codex" ? (
										<>
											<option value="anthropic-messages">{t("provider.apiAnthropic")}</option>
											{id !== "grok" ? <option value="google-generative-ai">{t("provider.apiGoogle")}</option> : null}
										</>
									) : null}
								</select>
							</label>
							<label className="setup-url">
								{t("provider.baseUrl")}
								<input
									type="url"
									required
									placeholder={t("provider.baseUrlPlaceholder")}
									value={url}
									onChange={(e) => setUrl(e.target.value)}
								/>
							</label>
							<label>
								{t("provider.apiKey")}
								<input
									type="password"
									autoComplete="off"
									placeholder={t(saved ? "provider.key" : "provider.apiKeyPlaceholder")}
									value={key}
									onChange={(e) => setKey(e.target.value)}
								/>
							</label>
							<label>
								{t("provider.modelId")}
								<input
									required
									placeholder={t("provider.modelIdPlaceholder")}
									value={model}
									onChange={(e) => setModel(e.target.value)}
								/>
							</label>
						</fieldset>
						<div className="setup-line">
							<button type="submit" className="primary setup-retry" disabled={busy}>
								{t(busy ? "setup.starting" : "setup.save")}
							</button>
						</div>
					</form>
				</details>
			)}
		</section>
	);
	return modal ? <DialogBackdrop onDismiss={close}>{content}</DialogBackdrop> : content;
}

export function KernelAuthDialog() {
	const id = usePiStore((s) => (s.activeSessionKey ? s.kernelAuth?.id : undefined));
	const dismiss = usePiStore((s) => s.dismissKernelAuth);
	return id ? <SetupModel key={id} id={id} onBack={dismiss} modal /> : null;
}

export function PiSetupGuide() {
	const t = useT();
	const [choice, select] = useState<KernelId>();
	const auth = usePiStore((s) => s.kernelAuth);
	const dismiss = usePiStore((s) => s.dismissKernelAuth);
	const selected = auth?.id ?? choice;
	const harnesses = usePiStore((s) => s.harnesses);
	const checking = usePiStore((s) => s.checkingRuntime);
	const checkFailed = usePiStore((s) => s.runtimeCheckFailed);
	const retry = usePiStore((s) => s.retryRuntime);
	const adding = usePiStore((s) => s.addingKernel);
	const error = usePiStore((s) => s.kernelAddError);
	const add = usePiStore((s) => s.addKernel);
	if (selected && (auth || harnesses.some((h) => h.id === selected && h.available)))
		return (
			<SetupModel
				key={selected}
				id={selected}
				onBack={() => {
					dismiss();
					select(undefined);
				}}
			/>
		);
	return (
		<section className="setup-guide" aria-label={t("setup.title")}>
			<div className="setup-header">
				<h2>{t("setup.title")}</h2>
				<p className="setup-lead">{t("setup.lead")}</p>
			</div>
			<div aria-live="polite">
				{(["pi", "opencode", "codex", "grok"] as const).map((id) => {
					const info = harnesses.find((h) => h.id === id);
					const name = harnessDisplayName(id, harnesses);
					const available = !!info?.available;
					const outdated = info?.missingReason === "node-too-old";
					const problem = outdated ? "node" : error?.id === id ? error.reason : undefined;
					return (
						<div key={id} className="kernel-row">
							<div className="setup-line">
								<HarnessLogo harness={id} size={20} />
								<strong>{name}</strong>
								<span className="kernel-version">
									{available || outdated
										? info?.version
										: adding === id
											? t("kernel.downloading")
											: t("kernel.missing")}
								</span>
								{!outdated && (
									<button
										type="button"
										className="primary setup-retry"
										disabled={checking || !!adding}
										aria-label={t(available ? "setup.use" : "kernel.add", { name })}
										onClick={async () => {
											if (available || (await add(id))) select(id);
										}}
									>
										{t(available ? "setup.next" : adding === id ? "kernel.adding" : "kernel.install")}
									</button>
								)}
							</div>
							{problem ? (
								<p className="setup-feedback" role="alert">
									{t(`kernel.add.${problem}`)}
								</p>
							) : null}
						</div>
					);
				})}
			</div>
			<div className="setup-line">
				<span className="kernel-hint" role="status">
					{t(checkFailed ? "setup.stillMissing" : "setup.offlineNote")}
				</span>
				<button className="text-button" disabled={checking || !!adding} onClick={() => void retry()}>
					<RefreshIcon size={14} />
					{t(checking ? "setup.checking" : "setup.retry")}
				</button>
			</div>
		</section>
	);
}
