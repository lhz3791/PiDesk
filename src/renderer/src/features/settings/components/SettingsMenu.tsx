import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { isMobileRemote } from "../../../app/bridge-mobile";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { ChevronRightIcon, GearIcon, TabTrack } from "../../../shared/ui";
import { KernelDialog } from "./KernelDialog";
import { useKernelUpdates } from "../lib/use-kernel-updates";
import { AppUpdateDialog } from "./AppUpdateDialog";
import { AppVersionButton, RestartAppButton, useAppUpdate } from "./AppVersionButton";
import {
	ContrastIcon,
	GlobeIcon,
	KernelIcon,
	McpIcon,
	MoonIcon,
	ProviderIcon,
	RemoteIcon,
	SkillsIcon,
	SunIcon,
} from "./icons";

const SkillsDialog = lazy(() => import("./SkillsDialog").then((m) => ({ default: m.SkillsDialog })));
const McpDialog = lazy(() => import("./McpDialog").then((m) => ({ default: m.McpDialog })));
const ProviderDialog = lazy(() => import("./ProviderDialog").then((m) => ({ default: m.ProviderDialog })));
const RemoteDialog = lazy(() => import("./RemoteDialog").then((m) => ({ default: m.RemoteDialog })));

/**
 * Language and theme change the shell, never the session, so they do not belong
 * in the session header next to compact.
 */
export function SettingsMenu() {
	const t = useT();
	const mobile = isMobileRemote();
	const locale = useUiStore((state) => state.locale);
	const theme = useUiStore((state) => state.theme);
	const setLocale = useUiStore((state) => state.setLocale);
	const setTheme = useUiStore((state) => state.setTheme);
	const appVersion = usePiStore((state) => state.bootstrap?.appVersion);
	const activeHarness = usePiStore((state) => state.activeHarness);
	const cwd = usePiStore((state) => state.cwd);
	const kernel =
		activeHarness === "pi" || activeHarness === "opencode" || activeHarness === "codex" || activeHarness === "grok"
			? activeHarness
			: null;
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	const update = useAppUpdate(close);
	const [kernelsOpen, setKernelsOpen] = useState(false);
	const kernels = useKernelUpdates(kernelsOpen && !mobile);
	const kernelCount = kernels.state.rows.filter((row) => row.status === "available").length;
	const indicator = update.available ?? (kernelCount ? t("kernel.count", { count: kernelCount }) : undefined);
	const gearIndicator = mobile ? undefined : indicator;
	const [skillsOpen, setSkillsOpen] = useState(false);
	const [mcpOpen, setMcpOpen] = useState(false);
	const [providersOpen, setProvidersOpen] = useState(false);
	const [remoteOpen, setRemoteOpen] = useState(false);
	const [remoteCount, setRemoteCount] = useState(0);
	const [remoteEnabled, setRemoteEnabled] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	useDismissPopover(open, ref, close);

	useEffect(() => {
		if (mobile) return;
		let alive = true;
		void window.pi
			?.getRemoteStatus?.()
			.then((status) => {
				if (alive) {
					setRemoteCount(status.activeConnections.length);
					setRemoteEnabled(status.enabled);
				}
			})
			.catch(() => {});
		const unsub = window.pi?.onRemoteChanged?.((status) => {
			if (alive) {
				setRemoteCount(status.activeConnections.length);
				setRemoteEnabled(status.enabled);
			}
		});
		return () => {
			alive = false;
			unsub?.();
		};
	}, [mobile]);

	if (mobile) {
		return (
			<div className="settings-menu" ref={ref}>
				{open ? (
					<div className="rail-popover settings-popover" role="group" aria-label={t("app.settings")}>
						<div className="settings-appearance">
							<div className="settings-pref">
								<span className="settings-link-icon">
									<GlobeIcon />
								</span>
								<span className="settings-pref-name">{t("app.language")}</span>
								<TabTrack className="settings-choices" activeKey={locale}>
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
								</TabTrack>
							</div>
							<div className="settings-pref">
								<span className="settings-link-icon">
									<ContrastIcon />
								</span>
								<span className="settings-pref-name">{t("app.theme")}</span>
								<TabTrack className="settings-choices" activeKey={`${theme}:${locale}`}>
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
								</TabTrack>
							</div>
						</div>
					</div>
				) : null}
				<button
					className="sidebar-link footer-settings"
					data-open={open}
					aria-expanded={open}
					onClick={() => setOpen((value) => !value)}
				>
					<span className="settings-gear">
						<GearIcon />
					</span>
					{t("app.settings")}
				</button>
			</div>
		);
	}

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
							{
								label: remoteCount ? t("remote.connectedCount", { count: remoteCount }) : t("remote.title"),
								icon: <RemoteIcon />,
								open: setRemoteOpen,
								active: remoteEnabled,
							},
						].map((entry) => (
							<button
								key={entry.label}
								className="settings-link"
								onClick={() => {
									setOpen(false);
									entry.open(true);
								}}
							>
								<span className="settings-link-icon" data-active={entry.active || undefined}>
									{entry.icon}
								</span>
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
							<TabTrack className="settings-choices" activeKey={locale}>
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
							</TabTrack>
						</div>
						<div className="settings-pref">
							<span className="settings-link-icon">
								<ContrastIcon />
							</span>
							<span className="settings-pref-name">{t("app.theme")}</span>
							<TabTrack className="settings-choices" activeKey={`${theme}:${locale}`}>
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
							</TabTrack>
						</div>
						<RestartAppButton update={update} installing={Boolean(kernels.state.installing)} />
					</div>
					<AppVersionButton version={appVersion} update={update} />
				</div>
			) : null}
			<button
				className="sidebar-link footer-settings"
				data-open={open}
				aria-expanded={open}
				aria-label={gearIndicator ? `${t("app.settings")} · ${gearIndicator}` : undefined}
				title={gearIndicator}
				onClick={() => setOpen((value) => !value)}
			>
				<span className="settings-gear">
					<GearIcon />
					{indicator ? <span className="settings-update-dot" aria-hidden="true" /> : null}
				</span>
				{t("app.settings")}
			</button>
			{update.dialogOpen && update.release && !mobile ? <AppUpdateDialog update={update} /> : null}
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
			{remoteOpen ? (
				<Suspense fallback={null}>
					<RemoteDialog onClose={() => setRemoteOpen(false)} />
				</Suspense>
			) : null}
		</div>
	);
}
