import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { ChevronRightIcon, GearIcon } from "../../../shared/ui";
import { AppVersionButton, useAppUpdate } from "./AppVersionButton";
import { ContrastIcon, GlobeIcon, McpIcon, MoonIcon, ProviderIcon, SunIcon } from "./icons";

const McpDialog = lazy(() => import("./McpDialog").then((m) => ({ default: m.McpDialog })));
const ProviderDialog = lazy(() => import("./ProviderDialog").then((m) => ({ default: m.ProviderDialog })));

/**
 * Language and theme change the shell, never the session, so they do not belong
 * in the session header next to compact.
 */
export function SettingsMenu() {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const theme = useUiStore((state) => state.theme);
	const setLocale = useUiStore((state) => state.setLocale);
	const setTheme = useUiStore((state) => state.setTheme);
	const appVersion = usePiStore((state) => state.bootstrap?.appVersion);
	const update = useAppUpdate();
	const [open, setOpen] = useState(false);
	const [mcpOpen, setMcpOpen] = useState(false);
	const [providersOpen, setProvidersOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	useEffect(() => {
		const openProviders = () => {
			setOpen(false);
			setProvidersOpen(true);
		};
		window.addEventListener("pi:open-providers", openProviders);
		return () => window.removeEventListener("pi:open-providers", openProviders);
	}, []);

	return (
		<div className="settings-menu" ref={ref}>
			{open ? (
				<div className="rail-popover settings-popover" role="group" aria-label={t("app.settings")}>
					<div className="settings-links">
						{[
							{ label: t("app.providers"), icon: <ProviderIcon />, open: setProvidersOpen },
							{ label: t("app.mcp"), icon: <McpIcon />, open: setMcpOpen },
						].map((entry) => (
							<button
								key={entry.label}
								className="settings-link"
								onClick={() => {
									setOpen(false);
									entry.open(true);
								}}
							>
								<span className="settings-link-icon">{entry.icon}</span>
								<span className="settings-link-name">{entry.label}</span>
								<ChevronRightIcon size={11} />
							</button>
						))}
					</div>
					<div className="settings-appearance">
						<div className="settings-pref">
							<span className="settings-link-icon">
								<GlobeIcon />
							</span>
							<span className="settings-pref-name">{t("app.language")}</span>
							<div className="settings-choices">
								<button
									aria-pressed={locale === "zh"}
									data-active={locale === "zh"}
									onClick={() => void setLocale("zh")}
								>
									{t("app.languageZh")}
								</button>
								<button
									aria-pressed={locale === "en"}
									data-active={locale === "en"}
									onClick={() => void setLocale("en")}
								>
									{t("app.languageEn")}
								</button>
							</div>
						</div>
						<div className="settings-pref">
							<span className="settings-link-icon">
								<ContrastIcon />
							</span>
							<span className="settings-pref-name">{t("app.theme")}</span>
							<div className="settings-choices">
								<button
									aria-pressed={theme === "light"}
									data-active={theme === "light"}
									onClick={() => void setTheme("light")}
								>
									<SunIcon />
									{t("app.themeLight")}
								</button>
								<button
									aria-pressed={theme === "dark"}
									data-active={theme === "dark"}
									onClick={() => void setTheme("dark")}
								>
									<MoonIcon />
									{t("app.themeDark")}
								</button>
							</div>
						</div>
					</div>
					<AppVersionButton version={appVersion} update={update} />
				</div>
			) : null}
			<button
				className="sidebar-link footer-settings"
				data-open={open}
				aria-expanded={open}
				aria-label={update.available ? `${t("app.settings")} · ${update.available}` : undefined}
				title={update.available ?? undefined}
				onClick={() => setOpen((value) => !value)}
			>
				<span className="settings-gear">
					<GearIcon />
					{update.available ? <span className="settings-update-dot" aria-hidden="true" /> : null}
				</span>
				{t("app.settings")}
			</button>
			{mcpOpen ? (
				<Suspense fallback={null}>
					<McpDialog onClose={() => setMcpOpen(false)} />
				</Suspense>
			) : null}
			{providersOpen ? (
				<Suspense fallback={null}>
					<ProviderDialog onClose={() => setProvidersOpen(false)} />
				</Suspense>
			) : null}
		</div>
	);
}
