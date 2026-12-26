import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";

/** Keep the same row under the reader when an older page arrives in either column. */
export function EarlierMessages({
	container,
	offset,
	loading,
	panePath,
}: {
	container: RefObject<HTMLDivElement | null>;
	offset: number;
	loading: boolean;
	panePath?: string;
}) {
	const t = useT();
	const load = usePiStore((state) => state.loadEarlierMessages);
	const sentinel = useRef<HTMLDivElement>(null);
	const anchor = useRef<{ offset: number; height: number } | null>(null);
	const request = useCallback(
		(el: HTMLDivElement | null) => {
			if (!el || !offset || anchor.current) return;
			anchor.current = { offset, height: el.scrollHeight };
			const pending = anchor.current;
			void load(undefined, panePath).then((loaded) => {
				if (!loaded && anchor.current === pending) anchor.current = null;
			});
		},
		[offset, load, panePath],
	);

	useLayoutEffect(() => {
		const el = container.current;
		const before = anchor.current;
		if (!el || !before) return;
		if (offset < before.offset) el.scrollBy(0, Math.max(0, el.scrollHeight - before.height));
		if (!loading || offset < before.offset) anchor.current = null;
	}, [container, offset, loading]);

	useEffect(() => {
		const root = container.current;
		if (!root || !sentinel.current || !offset || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) request(root);
			},
			{ root, rootMargin: "300px 0px 0px 0px" },
		);
		observer.observe(sentinel.current);
		return () => observer.disconnect();
	}, [container, offset, request]);

	return offset > 0 ? (
		<div className="transcript-load-earlier" ref={sentinel}>
			<button
				type="button"
				className="transcript-load-earlier-btn"
				onClick={() => request(container.current)}
				disabled={loading}
			>
				{loading ? t("transcript.loadingEarlier") : t("transcript.loadEarlier", { count: offset })}
			</button>
		</div>
	) : null;
}
