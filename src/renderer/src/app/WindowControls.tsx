import { useEffect, useState } from "react";

import { useT } from "../i18n";
import { CrossIcon, Icon } from "../shared/ui";
import { tauriWindow } from "./bridge-tauri";

/** The undecorated Tauri window uses the 38px strip for navigation, window
 * dragging and these controls. */
export function WindowControls() {
	const t = useT();
	const [current] = useState(tauriWindow);
	const [maximized, setMaximized] = useState(false);

	useEffect(() => {
		if (!current) return;
		// The desktop and a double-click on the drag region can maximize too.
		// Query after resizing settles, not once per pixel along a dragged edge.
		let timer: number | undefined;
		const sync = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => void current.isMaximized().then(setMaximized), 100);
		};
		sync();
		window.addEventListener("resize", sync);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener("resize", sync);
		};
	}, [current]);

	if (!current) return null;
	const sizeLabel = t(maximized ? "window.restore" : "window.maximize");
	return (
		<div className="window-controls" data-maximized={maximized} data-tauri-drag-region="false">
			<button
				type="button"
				title={t("window.minimize")}
				aria-label={t("window.minimize")}
				onClick={() => void current.minimize()}
			>
				<Icon size={16}>
					<path d="M4 12h16" />
				</Icon>
			</button>
			<button type="button" title={sizeLabel} aria-label={sizeLabel} onClick={() => void current.toggleMaximize()}>
				<Icon size={16}>
					{maximized ? (
						<>
							<rect x="4.5" y="8.5" width="11" height="11" />
							<path d="M8.5 6.5v-2h11v11h-2" />
						</>
					) : (
						<rect x="5" y="5" width="14" height="14" rx="2" />
					)}
				</Icon>
			</button>
			<button
				type="button"
				title={t("window.close")}
				aria-label={t("window.close")}
				onClick={() => void current.close()}
			>
				<CrossIcon size={16} />
			</button>
		</div>
	);
}
