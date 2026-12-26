import { lazy, Suspense, useCallback, useRef, useState } from "react";

import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { ChevronRightIcon, GearIcon } from "../../../shared/ui";
import { KernelDialog } from "./KernelDialog";
import { useKernelUpdates } from "../lib/use-kernel-updates";
import { AppVersionButton, useAppUpdate } from "./AppVersionButton";
import { ContrastIcon, GlobeIcon, KernelIcon, McpIcon, MoonIcon, ProviderIcon, SkillsIcon, SunIcon } from "./icons";

const SkillsDialog = lazy(() => import("./SkillsDialog").then((m) => ({ default: m.SkillsDialog })));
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
	const activeHarness = usePiStore((state) => state.activeHarness);
	const cwd = usePiStore((state) => state.cwd);
	const kernel =
		activeHarness === "pi" || activeHarness === "opencode" || activeHarness === "codex" ? activeHarness : null;
	const update = useAppUpdate();
	const [open, setOpen] = useState(false);
	const [kernelsOpen, setKernelsOpen] = useState(false);
	const kernels = useKernelUpdates(kernelsOpen);
	const kernelCount = kernels.state.rows.filter((row) => row.status === "available").length;
	const indicator = update.available ?? (kernelCount ? t("kernel.count", { count: kernelCount }) : undefined);
	const [skillsOpen, setSkillsOpen] = useState(false);
	const [mcpOpen, setMcpOpen] = useState(false);
	const [providersOpen, setProvidersOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	return (
		<div className="settings-menu" ref={ref}>
			{open ? (
				<div className="rail-popover settings-popover" role="group" aria-label={t("app.settings")}>
					<div className="settings-links">
						{[
							{
								label: kernelCount ? t("kernel.count", { count: kernelCount }) : t("kernel.title"),
								icon: <KernelIcon />,
								open: setKernelsOpen,
							},
							{ label: t("app.providers"), icon: <ProviderIcon />, open: setProvidersOpen },
							{ label: t("app.mcp"), icon: <McpIcon />, open: setMcpOpen },
							...(kernel ? [{ label: t("app.skills"), icon: <SkillsIcon />, open: setSkillsOpen }] : []),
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
				aria-label={indicator ? `${t("app.settings")} · ${indicator}` : undefined}
				title={indicator}
				onClick={() => setOpen((value) => !value)}
			>
				<span className="settings-gear">
					<GearIcon />
					{indicator ? <span className="settings-update-dot" aria-hidden="true" /> : null}
				</span>
				{t("app.settings")}
			</button>
			{kernelsOpen ? <KernelDialog updates={kernels} onClose={() => setKernelsOpen(false)} /> : null}
			{skillsOpen && kernel ? (
				<Suspense fallback={null}>
					<SkillsDialog key={`${kernel}:${cwd}`} kernel={kernel} cwd={cwd} onClose={() => setSkillsOpen(false)} />
				</Suspense>
			) : null}
			{mcpOpen ? (
				<Suspense fallback={null}>
					<McpDialog key={activeHarness} onClose={() => setMcpOpen(false)} />
				</Suspense>
			) : null}
			{providersOpen ? (
				<Suspense fallback={null}>
					<ProviderDialog key={activeHarness} onClose={() => setProvidersOpen(false)} />
				</Suspense>
			) : null}
		</div>
	);
}
