import "../styles.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { ErrorBoundary } from "./error-boundary";
import { installErrorReporting } from "./error-report";
import { installMobileBridge } from "./bridge-mobile";
import { installTauriBridge } from "./bridge-tauri";
import { installScrollbarReveal } from "../shared/lib/scroll-reveal";
import { t } from "../i18n";
import { usePiStore } from "./store";
import { applyInitialUi } from "./settings-store";

const container = document.getElementById("root");
if (!container) throw new Error("Root container missing");

function boot(root: HTMLElement): void {
	if (installMobileBridge((name) => usePiStore.getState().pushNotice("success", t("viewer.downloaded", { name })))) {
		document.documentElement.dataset.remote = "mobile";
	} else {
		installTauriBridge();
	}
	applyInitialUi();

	const platform =
		new URLSearchParams(window.location.search).get("platform") ||
		(/\bMac\b/i.test(navigator.userAgent) ? "darwin" : undefined);
	if (platform) document.documentElement.dataset.platform = platform;

	installScrollbarReveal();
	installErrorReporting();

	createRoot(root).render(
		<StrictMode>
			<ErrorBoundary>
				<App />
			</ErrorBoundary>
		</StrictMode>,
	);
}

boot(container);
