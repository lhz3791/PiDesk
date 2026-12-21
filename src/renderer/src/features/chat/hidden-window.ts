import { clearHighlightCache } from "../../shared/lib/highlight";
import { trimSnapshots } from "./buffers";
import { clearMarkdownCache } from "./lib/markdown-cache";
import { clearMarkdownAudioCache } from "./lib/markdown-audio";
import { clearMarkdownImageCache } from "./lib/markdown-image";

function releaseDerivedViews() {
	clearHighlightCache();
	clearMarkdownCache();
	clearMarkdownImageCache();
	clearMarkdownAudioCache();
	trimSnapshots(true);
}

/** Minimize is different from switching focus. Only a sustained hidden
 * interval should evict the working set; don't poll while the window sleeps. */
export function watchHiddenWindow(
	page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">,
	release = releaseDerivedViews,
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const sync = () => {
		clearTimeout(timer);
		if (!page.hidden) return;
		timer = setTimeout(() => {
			if (page.hidden) release();
		}, 30_000);
	};
	page.addEventListener("visibilitychange", sync);
	sync();
	return () => {
		clearTimeout(timer);
		page.removeEventListener("visibilitychange", sync);
	};
}
