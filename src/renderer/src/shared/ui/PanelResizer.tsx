import { useLayoutEffect, useRef } from "react";

import { useT } from "../../i18n";
import { COMPACT_LAYOUT_QUERY } from "../lib/use-compact-layout";

type Side = "left" | "right";

function saveWidth(key: string, width?: number) {
	try {
		if (width === undefined) localStorage.removeItem(key);
		else localStorage.setItem(key, String(width));
	} catch {
		// The current window can still resize with persistent storage disabled.
	}
}

/** Resize only the rail. Pointer movement should not re-render a streaming conversation. */
export function PanelResizer({ side }: { side: Side }) {
	const t = useT();
	const ref = useRef<HTMLDivElement>(null);
	const drag = useRef<{ id: number; start: number; width: number } | null>(null);
	const left = side === "left";
	const direction = left ? 1 : -1;
	const label = t(left ? "window.resizeSidebar" : "window.resizeWorkspace");
	const property = left ? "--sidebar-width" : "--rightbar-width";
	const key = "pidesk" + property;

	useLayoutEffect(() => {
		const handle = ref.current!;
		const panel = handle.parentElement!;
		const mode = window.matchMedia(COMPACT_LAYOUT_QUERY);
		const restore = () => {
			panel.style.removeProperty(property);
			panel.style.removeProperty("--drawer-width");
			try {
				const width = Number(localStorage.getItem(key + (mode.matches ? "-drawer" : "")));
				if (width >= 210 && width <= 520) {
					panel.style.setProperty(
						mode.matches ? "--drawer-width" : property,
						mode.matches ? "min(86vw, " + width + "px)" : width + "px",
					);
				}
			} catch {
				// Use the theme defaults.
			}
		};
		restore();
		mode.addEventListener("change", restore);
		const observer = new ResizeObserver(() => {
			handle.setAttribute("aria-valuenow", String(panel.offsetWidth));
		});
		observer.observe(panel);
		return () => {
			observer.disconnect();
			mode.removeEventListener("change", restore);
		};
	}, [key, property]);

	const resize = (requested?: number, persist = false) => {
		const panel = ref.current!.parentElement!;
		const compact = window.matchMedia(COMPACT_LAYOUT_QUERY).matches;
		const limit = compact ? Math.min(520, window.innerWidth * 0.86) : parseFloat(getComputedStyle(panel).maxWidth);
		const width = requested === undefined ? undefined : Math.round(Math.min(limit, Math.max(210, requested)));
		panel.style.setProperty(
			compact ? "--drawer-width" : property,
			width ? (compact ? "min(86vw, " + width + "px)" : width + "px") : "",
		);
		if (persist) saveWidth(key + (compact ? "-drawer" : ""), width);
	};

	return (
		<div
			ref={ref}
			role="separator"
			className="panel-resizer"
			aria-orientation="vertical"
			aria-label={label}
			aria-valuemin={210}
			aria-valuemax={520}
			tabIndex={0}
			onPointerDown={(event) => {
				if (event.button !== 0 || !event.isPrimary) return;
				event.preventDefault();
				const handle = event.currentTarget;
				drag.current = { id: event.pointerId, start: event.clientX, width: handle.parentElement!.offsetWidth };
				handle.setPointerCapture(event.pointerId);
				handle.dataset.dragging = "true";
			}}
			onPointerMove={(event) => {
				const press = drag.current;
				if (press?.id === event.pointerId) resize(press.width + direction * (event.clientX - press.start));
			}}
			onLostPointerCapture={(event) => {
				if (drag.current?.id !== event.pointerId) return;
				drag.current = null;
				const handle = event.currentTarget;
				resize(handle.parentElement!.offsetWidth, true);
				delete handle.dataset.dragging;
			}}
			onDoubleClick={() => resize(undefined, true)}
			onKeyDown={(event) => {
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
				event.preventDefault();
				const step = event.key === "ArrowLeft" ? -12 : 12;
				resize(event.currentTarget.parentElement!.offsetWidth + direction * step, true);
			}}
		/>
	);
}
