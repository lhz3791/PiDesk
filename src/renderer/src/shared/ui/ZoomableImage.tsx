import { useCallback, useState } from "react";
import { createPortal } from "react-dom";

import { useT } from "../../i18n";
import { CrossIcon } from "./icons";
import { useEscapeToClose } from "../lib/use-dismiss";

interface ZoomableImageProps {
	src: string;
	alt: string;
	/** Tooltip on the thumbnail; defaults to the localized "click to enlarge". */
	title?: string;
	className?: string;
}

/**
 * An image over the whole app, closed by a click, the close button or Escape.
 *
 * Portalled out of the tree because every host clips: the composer and tool
 * chips use `overflow: hidden`, and the transcript scrolls, so an enlarged
 * picture rendered in place would be cut off or scrolled away with its bubble.
 */
function ImageOverlay({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
	const t = useT();

	useEscapeToClose(onClose);

	return createPortal(
		<div className="image-lightbox" role="dialog" aria-modal="true" aria-label={t("image.close")} onClick={onClose}>
			<img src={src} alt={alt} decoding="async" />
			<button
				type="button"
				className="image-lightbox-close"
				onClick={onClose}
				title={t("image.close")}
				aria-label={t("image.close")}
				autoFocus
			>
				<CrossIcon size={17} />
			</button>
		</div>,
		document.body,
	);
}

/**
 * A thumbnail that enlarges its picture over the app when clicked.
 *
 * The state is local so a click re-renders one attachment or one transcript
 * item; the images themselves are already in memory as data URLs, so the
 * overlay is just a second render of the same source.
 */
export function ZoomableImage({ src, alt, title, className }: ZoomableImageProps) {
	const t = useT();
	const [zoomed, setZoomed] = useState(false);
	const close = useCallback(() => setZoomed(false), []);

	return (
		<>
			<button
				type="button"
				className={className ? `zoomable-image ${className}` : "zoomable-image"}
				onClick={() => setZoomed(true)}
				title={title ?? t("image.enlarge")}
				aria-label={t("image.enlarge")}
			>
				<img src={src} alt={alt} loading="lazy" decoding="async" />
			</button>
			{zoomed ? <ImageOverlay src={src} alt={alt} onClose={close} /> : null}
		</>
	);
}
