import { usePiStore } from "../../../app/store";
import { DiffPane } from "./DiffView";
import { FilePane } from "./FilePane";

export { ChangeSteps, DiffView } from "./DiffView";
export { FileConflictBanner } from "./FileConflictBanner";
export { FileEditor, FilePreviewBody } from "./FilePane";

/**
 * The main area's viewer: a file preview or a git comparison shown where the
 * transcript otherwise is, entered from the right sidebar and left with ✕ (or
 * Esc, when not typing).
 */
export function MainViewer() {
	const previewPath = usePiStore((state) => state.previewPath);
	const diffChange = usePiStore((state) => state.diffChange);
	const diffCommit = usePiStore((state) => state.diffCommit);
	const commitFile = usePiStore((state) => state.commitFile);
	const closePreview = usePiStore((state) => state.closePreview);
	const closeDiff = usePiStore((state) => state.closeDiff);
	const closeCommitFile = usePiStore((state) => state.closeCommitFile);

	if (previewPath) return <FilePane key={previewPath} path={previewPath} onClose={closePreview} />;
	if (diffChange) return <DiffPane key={diffChange.path} change={diffChange} onClose={closeDiff} />;
	if (commitFile && diffCommit) {
		// The commit joins the key: two commits that touch the same file must not
		// hand their fetch state to each other.
		return (
			<DiffPane
				key={`${diffCommit.hash} ${commitFile.path}`}
				change={commitFile}
				commit={diffCommit}
				onClose={closeCommitFile}
			/>
		);
	}
	return null;
}
