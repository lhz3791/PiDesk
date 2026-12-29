import type { KernelUpdate } from "@shared/protocol/types";
import { useUiStore } from "../../../app/settings-store";
import { HarnessLogo } from "../../../shared/ui";
import { useT } from "../../../i18n";

/** Extracts the version token from CLI output (e.g. `"opencode v2.6.6"` -> `"v2.6.6"`). */
export function formatHarnessVersion(version?: string): string | undefined {
	const trimmed = version?.trim();
	if (!trimmed) return undefined;
	const tokens = trimmed.split(/\s+/);
	return tokens.find((token) => /\d/.test(token)) ?? tokens[tokens.length - 1];
}

export function DefaultKernel({ row, name, disabled }: { row: KernelUpdate; name: string; disabled?: boolean }) {
	const t = useT();
	const { id } = row;
	const selected = useUiStore((s) => s.defaultHarness === id);
	const setDefault = useUiStore((s) => s.setDefaultHarness);
	const missing = row.status === "missing";
	const title = t("kernel.setDefault", { name });
	return (
		<label
			className="kernel-name"
			data-missing={missing}
			title={disabled ? t("kernel.add.node") : missing ? t("harness.unavailable") : title}
		>
			<input
				type="radio"
				name="default-kernel"
				value={id}
				aria-label={title}
				disabled={missing || disabled}
				checked={selected}
				onChange={() => void setDefault(id)}
			/>
			<HarnessLogo harness={id} size={18} />
			<strong>{name}</strong>
			{selected ? <span className="kernel-default">{t("kernel.default")}</span> : null}
			{row.current ? <span className="kernel-version">{row.current}</span> : null}
			{row.status === "available" && row.latest ? (
				<span className="kernel-target">
					{row.current ? "→ " + row.latest : t("kernel.latest", { version: row.latest })}
				</span>
			) : null}
		</label>
	);
}
