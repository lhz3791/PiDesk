import { useT } from "../../../i18n";
import { TabTrack } from "../../../shared/ui";
import type { ModelTab } from "../lib/models";

export function ModelScopeTabs({
	tab,
	panelId,
	onChange,
}: {
	tab: ModelTab;
	panelId: string;
	onChange: (next: ModelTab) => void;
}) {
	const t = useT();
	return (
		<TabTrack className="panel-tabs picker-scope" activeKey={tab} role="tablist" aria-label={t("composer.model")}>
			{(["scoped", "all"] as const).map((value) => (
				<button
					key={value}
					type="button"
					className="panel-tab"
					role="tab"
					id={`${panelId}-${value}`}
					aria-controls={panelId}
					aria-selected={tab === value}
					data-active={tab === value}
					tabIndex={tab === value ? 0 : -1}
					onClick={() => onChange(value)}
					onKeyDown={(event) => {
						if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
						event.preventDefault();
						const next = value === "scoped" ? "all" : "scoped";
						onChange(next);
						document.getElementById(`${panelId}-${next}`)?.focus();
					}}
				>
					{value === "scoped" ? t("picker.preferred") : t("picker.all")}
				</button>
			))}
		</TabTrack>
	);
}
