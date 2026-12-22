import { useState } from "react";

import { presentErrorText } from "../../../shared/lib/error-display";
import type { HarnessId } from "@shared/domain/harness";
import type { McpConfig, McpExposure, McpServerInput, McpServerSummary, McpTransport } from "@shared/protocol/types";

import { useT, type MessageKey } from "../../../i18n";
import { submitOnEnter } from "../../../shared/lib/submit-on-enter";
import { formatArgs, formatPairs, parseArgs, parsePairs, parseToolExposure } from "../lib/mcp-form";

/** pi's own rule: the name becomes part of every tool name. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

const EXPOSURE_OPTIONS: Array<{ mode: McpExposure; label: MessageKey; hint: MessageKey }> = [
	{ mode: "codemode", label: "mcp.exposureCodemode", hint: "mcp.exposureCodemodeHint" },
	{ mode: "deferred", label: "mcp.exposureDeferred", hint: "mcp.exposureDeferredHint" },
	{ mode: "direct", label: "mcp.exposureDirect", hint: "mcp.exposureDirectHint" },
	{ mode: "hidden", label: "mcp.exposureHidden", hint: "mcp.exposureHiddenHint" },
];

/**
 * The add/edit form for one MCP server.
 *
 * The form edits the fields pi's JSON format shares across clients; everything
 * else in the entry (exposure, oauth, timeout) is kept by the main process when
 * it writes the file back.
 */
export function McpServerForm({
	server,
	harness,
	onCancel,
	onSaved,
}: {
	server?: McpServerSummary;
	harness: HarnessId;
	onCancel: () => void;
	onSaved: (config: McpConfig) => void;
}) {
	const t = useT();
	const isPi = harness === "pi";
	const [name, setName] = useState(server?.name ?? "");
	const [transport, setTransport] = useState<McpTransport>(server?.transport ?? "stdio");
	const [exposure, setExposure] = useState<McpExposure>(server?.exposure ?? "codemode");
	const [toolExposure, setToolExposure] = useState(formatPairs(server?.toolExposure));
	const [command, setCommand] = useState(server?.command ?? "");
	const [args, setArgs] = useState(formatArgs(server?.args));
	const [cwd, setCwd] = useState(server?.cwd ?? "");
	const [env, setEnv] = useState(formatPairs(server?.env));
	const [url, setUrl] = useState(server?.url ?? "");
	const [headers, setHeaders] = useState(formatPairs(server?.headers));
	const [description, setDescription] = useState(server?.description ?? "");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const submit = async () => {
		if (busy) return;
		const trimmedName = name.trim();
		if (!trimmedName) {
			setError(t("mcp.nameRequired"));
			return;
		}
		if (!NAME.test(trimmedName)) {
			setError(t("mcp.badName"));
			return;
		}
		if (transport === "stdio" && !command.trim()) {
			setError(t("mcp.commandRequired"));
			return;
		}
		if (transport === "http" && !/^https?:\/\//i.test(url.trim())) {
			setError(t("mcp.badUrl"));
			return;
		}
		const envValues = transport === "stdio" ? parsePairs(env) : {};
		const headerValues = transport === "http" ? parsePairs(headers) : {};
		const toolExposureValues = isPi ? parseToolExposure(toolExposure) : undefined;
		if (!envValues || !headerValues) {
			setError(t("mcp.badPairs"));
			return;
		}
		if (toolExposureValues === null) {
			setError(t("mcp.badToolExposure"));
			return;
		}

		const input: McpServerInput = {
			...(server ? { previousName: server.name } : {}),
			name: trimmedName,
			transport,
			...(isPi ? { exposure, ...(toolExposureValues ? { toolExposure: toolExposureValues } : {}) } : {}),
			...(transport === "stdio"
				? {
						command: command.trim(),
						args: parseArgs(args),
						env: envValues,
						...(cwd.trim() ? { cwd: cwd.trim() } : {}),
					}
				: { url: url.trim(), headers: headerValues }),
			...(description.trim() ? { description: description.trim() } : {}),
		};

		setBusy(true);
		setError(null);
		try {
			onSaved(await window.pi.saveMcpServer(input, harness));
		} catch (cause) {
			setError(presentErrorText(cause));
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<div className="dialog-body mcp-form">
				<label className="mcp-field">
					<span>{t("mcp.name")}</span>
					<input
						autoFocus
						spellCheck={false}
						value={name}
						placeholder={t("mcp.namePlaceholder")}
						onChange={(event) => {
							setName(event.target.value);
							setError(null);
						}}
						onKeyDown={submitOnEnter(() => void submit())}
					/>
				</label>
				<div className="mcp-field">
					<span>{t("mcp.transport")}</span>
					<div className="settings-choices">
						<button
							aria-pressed={transport === "stdio"}
							data-active={transport === "stdio"}
							onClick={() => setTransport("stdio")}
						>
							{t("mcp.stdio")}
						</button>
						<button
							aria-pressed={transport === "http"}
							data-active={transport === "http"}
							onClick={() => setTransport("http")}
						>
							{t("mcp.http")}
						</button>
					</div>
				</div>
				{isPi ? (
					<>
						<div className="mcp-field">
							<span>{t("mcp.exposure")}</span>
							<div className="mcp-exposure">
								{EXPOSURE_OPTIONS.map((option) => (
									<button
										key={option.mode}
										aria-pressed={exposure === option.mode}
										data-active={exposure === option.mode}
										onClick={() => setExposure(option.mode)}
									>
										{t(option.label)}
									</button>
								))}
							</div>
							<span className="mcp-hint">{t(EXPOSURE_OPTIONS.find((option) => option.mode === exposure)!.hint)}</span>
						</div>
						<label className="mcp-field">
							<span>{t("mcp.toolExposure")}</span>
							<textarea
								spellCheck={false}
								rows={2}
								value={toolExposure}
								placeholder={t("mcp.toolExposurePlaceholder")}
								onChange={(event) => setToolExposure(event.target.value)}
							/>
							<span className="mcp-hint">{t("mcp.toolExposureHint")}</span>
						</label>
					</>
				) : null}
				{transport === "stdio" ? (
					<>
						<label className="mcp-field">
							<span>{t("mcp.command")}</span>
							<input
								spellCheck={false}
								value={command}
								placeholder={t("mcp.commandPlaceholder")}
								onChange={(event) => {
									setCommand(event.target.value);
									setError(null);
								}}
								onKeyDown={submitOnEnter(() => void submit())}
							/>
						</label>
						<label className="mcp-field">
							<span>{t("mcp.args")}</span>
							<textarea
								spellCheck={false}
								rows={3}
								value={args}
								placeholder={t("mcp.argsPlaceholder")}
								onChange={(event) => setArgs(event.target.value)}
							/>
						</label>
						<label className="mcp-field">
							<span>{t("mcp.cwd")}</span>
							<input
								spellCheck={false}
								value={cwd}
								placeholder={t("mcp.cwdPlaceholder")}
								onChange={(event) => setCwd(event.target.value)}
								onKeyDown={submitOnEnter(() => void submit())}
							/>
						</label>
						<label className="mcp-field">
							<span>{t("mcp.env")}</span>
							<textarea
								spellCheck={false}
								rows={3}
								value={env}
								placeholder={t("mcp.envPlaceholder")}
								onChange={(event) => setEnv(event.target.value)}
							/>
						</label>
					</>
				) : (
					<>
						<label className="mcp-field">
							<span>{t("mcp.url")}</span>
							<input
								spellCheck={false}
								value={url}
								placeholder={t("mcp.urlPlaceholder")}
								onChange={(event) => {
									setUrl(event.target.value);
									setError(null);
								}}
								onKeyDown={submitOnEnter(() => void submit())}
							/>
						</label>
						<label className="mcp-field">
							<span>{t("mcp.headers")}</span>
							<textarea
								spellCheck={false}
								rows={3}
								value={headers}
								placeholder={t("mcp.headersPlaceholder")}
								onChange={(event) => setHeaders(event.target.value)}
							/>
						</label>
					</>
				)}
				<label className="mcp-field">
					<span>{t("mcp.description")}</span>
					<input
						spellCheck={false}
						value={description}
						placeholder={t("mcp.descriptionPlaceholder")}
						onChange={(event) => setDescription(event.target.value)}
						onKeyDown={submitOnEnter(() => void submit())}
					/>
				</label>
				{error ? <div className="workspace-error">{error}</div> : null}
				<div className="mcp-note">{t("mcp.restartNote")}</div>
			</div>
			<div className="dialog-footer">
				<button className="text-button" onClick={onCancel} disabled={busy}>
					{t("mcp.cancel")}
				</button>
				<button className="primary" onClick={() => void submit()} disabled={busy}>
					{busy ? t("mcp.saving") : t("mcp.save")}
				</button>
			</div>
		</>
	);
}
