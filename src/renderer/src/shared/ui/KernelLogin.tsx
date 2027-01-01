import { useState } from "react";
import type { KernelId } from "@shared/protocol/types";
import { useT } from "../../i18n";

const commands = {
	pi: "pi",
	opencode: "opencode auth login",
	codex: "codex login",
	grok: "grok login",
};

export function KernelLogin({ id }: { id: KernelId }) {
	const t = useT();
	const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
	const command = commands[id];
	async function copyCommand() {
		try {
			await window.pi.copyText(command);
			setCopy("copied");
		} catch {
			setCopy("failed");
		}
	}
	return (
		<div className="setup-login">
			<p className="setup-lead">{t(id === "pi" ? "setup.piLogin" : "setup.cliLogin")}</p>
			<div className="setup-line">
				<code className="kernel-path">{command}</code>
				<button type="button" className="text-button" onClick={() => void copyCommand()} aria-live="polite">
					{t(copy === "copied" ? "setup.copied" : "setup.copyCommand")}
				</button>
			</div>
			{copy === "failed" ? <span role="alert">{t("setup.copyFailed")}</span> : null}
		</div>
	);
}
