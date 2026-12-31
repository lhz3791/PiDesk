import { memo, useState } from "react";

import { errorMessage } from "@shared/domain/errors";

import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { Icon } from "../../../shared/ui";

export const CodexFastModeButton = memo(function CodexFastModeButton({ disabled }: { disabled: boolean }) {
	const t = useT();
	const activeHarness = usePiStore((state) => state.activeHarness);
	const optionId = activeHarness === "codex" ? "fastMode" : activeHarness === "grok" ? "fast" : undefined;
	const mode = usePiStore((state) =>
		optionId ? state.configOptions.find((option) => option.id === optionId)?.currentValue : undefined,
	);
	const setConfigOption = usePiStore((state) => state.setConfigOption);
	const pushNotice = usePiStore((state) => state.pushNotice);
	const [pending, setPending] = useState(false);

	const onVal = optionId === "fast" ? "true" : "on";
	const offVal = optionId === "fast" ? "false" : "off";
	if (!optionId || (mode !== onVal && mode !== offVal)) return null;

	const enabled = mode === onVal;
	const toggle = async () => {
		setPending(true);
		try {
			await setConfigOption(optionId, enabled ? offVal : onVal);
		} catch (error) {
			pushNotice("error", errorMessage(error));
		} finally {
			setPending(false);
		}
	};
	return (
		<button
			type="button"
			className="codex-fast-mode"
			aria-label={t("composer.fastMode")}
			aria-pressed={enabled}
			title={t(enabled ? "composer.fastModeOn" : "composer.fastModeOff")}
			disabled={disabled || pending}
			onClick={toggle}
		>
			<Icon size={14}>
				<path d="M14.5 2 5 13.5h6L9.5 22 19 10.5h-6z" strokeWidth={1.75} fill={enabled ? "currentColor" : "none"} />
			</Icon>
		</button>
	);
});
