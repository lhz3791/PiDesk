import { useMemo } from "react";

import { useT, formatRelativeTime } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import type { SessionPreview } from "../../../app/store-types";
import {
	activeBlock,
	TranscriptCwdContext,
	TranscriptList,
	TranscriptReadOnlyContext,
	TranscriptScrollbar,
	TranscriptToolsContext,
	useStickToBottom,
} from "../../chat";
import { useUiStore } from "../../../app/settings-store";
import { sessionTitle } from "../lib/session-title";

/**
 * Header of the archived-session preview.
 *
 * The band the open session uses for its own actions is what identifies the
 * archived conversation instead: the badge says it is history, and the two
 * actions are the only things this read-only view can still change.
 */
export function SessionPreviewHeader({ preview }: { preview: SessionPreview }) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const restoreOne = usePiStore((state) => state.restoreOne);
	const closeSessionPreview = usePiStore((state) => state.closeSessionPreview);
	const archiving = usePiStore((state) => state.archivingSessions);
	const title = sessionTitle(preview.summary, locale);

	return (
		<div className="topbar">
			<div className="topbar-title">
				<h1 title={title}>{title}</h1>
				<span className="topbar-subtitle">{formatRelativeTime(preview.summary.modified, locale)}</span>
			</div>
			<div className="topbar-actions">
				<span className="pill">
					{t(preview.historyEntryId ? "history.title" : preview.readOnly ? "preview.readOnly" : "preview.badge")}
				</span>
				{!preview.historyEntryId && !preview.readOnly ? (
					<button className="text-button" onClick={() => void restoreOne(preview.summary.path)} disabled={archiving}>
						{archiving ? t("sidebar.restoring") : t("sidebar.restore")}
					</button>
				) : null}
				<button className="text-button" onClick={closeSessionPreview}>
					{t(preview.historyEntryId ? "history.back" : "preview.close")}
				</button>
			</div>
		</div>
	);
}

/**
 * Read-only transcript of an archived session.
 *
 * It shares the message components with the live chat but none of its sources:
 * the items and tool runs come from the file on disk, and nothing here streams,
 * so the composer and the status bar stay with the session that is actually open.
 */
export function SessionPreviewView({ preview }: { preview: SessionPreview }) {
	const t = useT();
	const { ref, setScrollTop, beginScrollbarDrag, scrollToElement } = useStickToBottom<HTMLDivElement>([preview.items]);
	const active = useMemo(() => activeBlock(preview.items), [preview.items]);

	return (
		<>
			<div className="transcript" ref={ref}>
				<div className="transcript-inner">
					{preview.loading ? (
						<div className="empty-state">
							<p>{t("preview.loading")}</p>
						</div>
					) : preview.error ? (
						<div className="empty-state">
							<h2>{t("preview.failed")}</h2>
							<p>{preview.error}</p>
						</div>
					) : preview.items.length === 0 ? (
						<div className="empty-state">
							<p>{t("preview.empty")}</p>
						</div>
					) : (
						<TranscriptCwdContext.Provider value={preview.summary.cwd}>
							<TranscriptReadOnlyContext.Provider value={true}>
								<TranscriptToolsContext.Provider value={preview.tools}>
									<TranscriptList
										key={preview.summary.path}
										items={preview.items}
										active={active}
										containerRef={ref}
										focus={preview.focus}
										scrollTo={scrollToElement}
									/>
								</TranscriptToolsContext.Provider>
							</TranscriptReadOnlyContext.Provider>
						</TranscriptCwdContext.Provider>
					)}
				</div>
			</div>
			<TranscriptScrollbar target={ref} setScrollTop={setScrollTop} onDragStart={beginScrollbarDrag} />
		</>
	);
}
