import { useEffect, useRef, useState } from "react";
import type { ImageContent } from "@shared/protocol/types";
import { useT } from "../../../i18n";
import { ZoomableImage } from "../../../shared/ui";
import { useHistoryContent } from "../lib/use-history-content";

/** The live tail stays mounted even while reading old pages. Drop its image
 * nodes outside the viewport too, preserving the measured space for scrolling. */
export function HistoryImages({ images, displayKey }: { images?: ImageContent[]; displayKey?: string }) {
	const t = useT();
	const row = useRef<HTMLDivElement>(null);
	const [folded, setFolded] = useState<number | null>(() =>
		displayKey && typeof IntersectionObserver !== "undefined" ? 36 : null,
	);
	useEffect(() => {
		const element = row.current;
		if (!element || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries.at(-1);
				if (!entry) return;
				if (entry.isIntersecting) setFolded(null);
				else if (
					entry.boundingClientRect.height &&
					!element.contains(document.activeElement) &&
					!document.querySelector(".image-lightbox")
				) {
					setFolded(entry.boundingClientRect.height);
				}
			},
			{ root: element.closest(".transcript"), rootMargin: "640px 0px" },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	const content = useHistoryContent(folded === null ? displayKey : undefined);
	return (
		<div className="images" ref={row} style={folded === null ? undefined : { height: folded }}>
			{folded !== null ? null : displayKey && !content ? (
				<span className="hint">
					{t(content === null ? "transcript.contentUnavailable" : "transcript.loadingContent")}
				</span>
			) : (
				(content?.images ?? images)?.map((image, index) => (
					<ZoomableImage key={index} src={`data:${image.mimeType};base64,${image.data}`} alt={t("message.imageAlt")} />
				))
			)}
		</div>
	);
}
