import { useEffect } from "react";

/**
 * Publishes the composer's height as a CSS variable on the document root.
 *
 * The jump-to-latest shortcut floats just above the composer, so it needs that
 * height even though the transcript no longer reserves it. It has to follow the
 * real box, because the composer grows with attachments and a multi-line draft.
 *
 * The variable lives on `documentElement`, not on `.main`: React rewrites the
 * inline `style` of elements it renders, which silently dropped the property and
 * left the shortcut floating at a stale height after the composer grew.
 */
export function useComposerHeight() {
	useEffect(() => {
		const composer = document.querySelector<HTMLElement>(".composer");
		if (!composer) return;
		const root = document.documentElement;
		let lastHeight = -1;
		const apply = (entries?: ResizeObserverEntry[]) => {
			const raw = entries?.[0]?.borderBoxSize?.[0]?.blockSize ?? composer.getBoundingClientRect().height;
			const height = Math.round(raw);
			if (height === lastHeight) return;
			lastHeight = height;
			root.style.setProperty("--composer-height", `${height}px`);
		};
		// Border-box: padding changes (a taller box while composing) count too.
		const observer = new ResizeObserver((entries) => apply(entries));
		observer.observe(composer, { box: "border-box" });
		apply();
		return () => {
			observer.disconnect();
			root.style.removeProperty("--composer-height");
		};
	}, []);
}
