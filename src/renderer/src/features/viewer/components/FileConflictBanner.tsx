import { useT } from "../../../i18n";
import type { ExternalFileChange } from "../lib/file-sync";

interface FileConflictBannerProps {
	externalChange: ExternalFileChange | null;
	editing: boolean;
	agentActive: boolean;
	comparing: boolean;
	saving: boolean;
	onToggleCompare: () => void;
	onReloadDisk: () => void;
	onForceSave: () => void;
}

/**
 * Quiet status banner shown above the editor when an agent is active in the
 * workspace or when a disk modification / deletion collides with a dirty draft.
 */
export function FileConflictBanner({
	externalChange,
	editing,
	agentActive,
	comparing,
	saving,
	onToggleCompare,
	onReloadDisk,
	onForceSave,
}: FileConflictBannerProps) {
	const t = useT();

	if (externalChange) {
		const isDeleted = externalChange.kind === "deleted";
		const canCompare = !isDeleted && externalChange.current.kind === "text";
		return (
			<div className="viewer-banner" data-tone="danger" role="alert">
				<span className="viewer-banner-text">
					{t(isDeleted ? "viewer.conflictDeleted" : "viewer.conflictModified")}
				</span>
				<div className="viewer-banner-actions">
					{canCompare ? (
						<button type="button" className="viewer-banner-button" onClick={onToggleCompare}>
							{t(comparing ? "viewer.backToEditor" : "viewer.compareConflict")}
						</button>
					) : null}
					{!isDeleted ? (
						<button type="button" className="viewer-banner-button" onClick={onReloadDisk}>
							{t("viewer.reloadDisk")}
						</button>
					) : null}
					<button
						type="button"
						className="viewer-banner-button"
						data-danger="true"
						disabled={saving}
						onClick={onForceSave}
					>
						{t(isDeleted ? "viewer.recreateSave" : "viewer.overwriteSave")}
					</button>
				</div>
			</div>
		);
	}

	if (editing && agentActive) {
		return (
			<div className="viewer-banner" data-tone="warning" role="status">
				<span className="viewer-banner-text">{t("viewer.agentRunningHint")}</span>
			</div>
		);
	}

	return null;
}
