/**
 * What the draft carries, drawn as one chip family.
 *
 * Images and files used to be two different things on screen: 56px thumbnails
 * in a row of their own, and text pills in a second row under it. A draft
 * holding both therefore read as two unrelated features stacked on each other.
 * Both are now one pill in one row, and the only difference is the leading box —
 * a picture for an image, a sheet glyph for a file — which is exactly the
 * difference worth showing. The body is a name either way, because both chips
 * name a file; an image's picture is what the model sees, a file's path is what
 * the message carries.
 */
import { memo, type ReactNode } from "react";

import { CrossIcon, FileGlyph, ZoomableImage } from "../../../shared/ui";
import { formatBytes, type ImageAttachment } from "../lib/attachments";
import type { FileReference } from "../lib/file-references";

function DraftChip({
	title,
	name,
	lead,
	removeLabel,
	onRemove,
}: {
	/** Full description on hover: a file's path, or an image's name and size. */
	title: string;
	name: string;
	/** The leading box: a thumbnail for an image, a glyph for a file. */
	lead: ReactNode;
	removeLabel: string;
	onRemove: () => void;
}) {
	return (
		<span className="composer-chip" title={title}>
			<span className="composer-chip-lead">{lead}</span>
			<span className="composer-chip-name">{name}</span>
			<button
				type="button"
				className="composer-chip-remove"
				onClick={onRemove}
				title={removeLabel}
				aria-label={removeLabel}
			>
				<CrossIcon />
			</button>
		</span>
	);
}

/**
 * The draft's attachments as one row of chips.
 *
 * Images come first: they are what the model sees directly, and a picture is the
 * quickest thing to recognise among a row of file names. Both kinds remove the
 * same way, so the row never mixes two interaction models either.
 */
export const DraftChips = memo(function DraftChips({
	images,
	files,
	labels,
	onRemoveImage,
	onRemoveFile,
}: {
	images: ImageAttachment[];
	files: FileReference[];
	/** Localized action labels: the remove button's only text. */
	labels: { image: string; file: string };
	onRemoveImage: (id: string) => void;
	onRemoveFile: (id: string) => void;
}) {
	return (
		<div className="composer-chips">
			{images.map((image) => (
				<DraftChip
					key={image.id}
					name={image.name}
					title={`${image.name} · ${formatBytes(image.size)}`}
					removeLabel={labels.image}
					onRemove={() => onRemoveImage(image.id)}
					// The zoom button fills the lead box, so a click still enlarges the
					// picture while the remove cross sits over its corner.
					lead={<ZoomableImage src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} />}
				/>
			))}
			{files.map((reference) => (
				<DraftChip
					key={reference.id}
					name={reference.name}
					title={reference.path}
					removeLabel={labels.file}
					onRemove={() => onRemoveFile(reference.id)}
					lead={<FileGlyph />}
				/>
			))}
		</div>
	);
});
