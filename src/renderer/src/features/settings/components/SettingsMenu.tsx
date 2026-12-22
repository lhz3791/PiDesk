import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { ChevronDownIcon, ChevronRightIcon, GearIcon, HarnessLogo } from "../../../shared/ui";
import { AppVersionButton, useAppUpdate } from "./AppVersionButton";
import { ContrastIcon, GlobeIcon, McpIcon, MoonIcon, ProviderIcon, SunIcon } from "./icons";

/** Extracts the version token from CLI output (e.g. `"opencode v2.6.6"` -> `"v2.6.6"`). */
export function formatHarnessVersion(version?: string): string | undefined {
	const trimmed = version?.trim();
	if (!trimmed) return undefined;
	const tokens = trimmed.split(/\s+/);
	return tokens.find((token) => /\d/.test(token)) ?? tokens[tokens.length - 1];
}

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
	const defaultHarness = useUiStore((state) => state.defaultHarness);
	const setDefaultHarness = useUiStore((state) => state.setDefaultHarness);
	const appVersion = usePiStore((state) => state.bootstrap?.appVersion);
	const harnesses = usePiStore((state) => state.harnesses);
	const activeHarness = usePiStore((state) => state.activeHarness);
	const session = usePiStore((state) => state.session);
	const hasItems = usePiStore((state) => state.items.length > 0);
	const newSession = usePiStore((state) => state.newSession);
	const pushNotice = usePiStore((state) => state.pushNotice);
	const update = useAppUpdate();
	const [open, setOpen] = useState(false);
	const [harnessOpen, setHarnessOpen] = useState(false);
	const [mcpOpen, setMcpOpen] = useState(false);
	const [providersOpen, setProvidersOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const harnessMenuRef = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => {
		setOpen(false);
		setHarnessOpen(false);
	}, []);
	const closeHarness = useCallback(() => setHarnessOpen(false), []);
	useDismissPopover(open, ref, close);
	useDismissPopover(harnessOpen, harnessMenuRef, closeHarness);
	const selectedHarness = harnesses.find((item) => item.id === defaultHarness) ?? harnesses[0];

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
						{harnesses.length > 1 ? (
							<div className="settings-pref">
								<span className="settings-link-icon">
									<ProviderIcon />
								</span>
								<span className="settings-pref-name">{t("harness.default")}</span>
								<div className="settings-harness-control" ref={harnessMenuRef}>
									<button
										type="button"
										className="settings-harness-trigger"
										aria-haspopup="listbox"
										aria-expanded={harnessOpen}
										data-open={harnessOpen}
										onClick={() => setHarnessOpen((value) => !value)}
									>
										<HarnessLogo harness={selectedHarness?.id ?? defaultHarness} size={13} />
										<span>{selectedHarness?.name ?? defaultHarness}</span>
										<ChevronDownIcon size={11} />
									</button>
									{harnessOpen ? (
										<div className="settings-harness-popover" role="listbox" aria-label={t("harness.default")}>
											{harnesses.map((item) => (
												<button
													key={item.id}
													type="button"
													role="option"
													aria-selected={item.id === defaultHarness}
													className="settings-harness-item"
													disabled={!item.available}
													data-active={item.id === defaultHarness}
													title={
														item.available
															? item.version
															: item.missingReason === "desktop-binary-only"
																? t("harness.desktopOnly")
																: t("harness.unavailable")
													}
													onClick={() => {
														setHarnessOpen(false);
														void setDefaultHarness(item.id);
														if (session?.isStreaming || session?.isCompacting) {
															pushNotice("info", t("harness.switchNextSession", { name: item.name }));
														} else if (activeHarness !== item.id) {
															void newSession({
																force: !session || (session.messageCount === 0 && !hasItems),
																harnessId: item.id,
															});
														}
													}}
												>
													<span className="settings-harness-label">
														<HarnessLogo harness={item.id} size={13} />
														<span>{item.name}</span>
													</span>
													<span className="settings-harness-meta">
														{item.available
															? (formatHarnessVersion(item.version) ?? t("harness.available"))
															: item.missingReason === "desktop-binary-only"
																? t("harness.desktopOnlyShort")
																: t("harness.missingShort")}
													</span>
												</button>
											))}
										</div>
									) : null}
								</div>
							</div>
						) : null}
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
