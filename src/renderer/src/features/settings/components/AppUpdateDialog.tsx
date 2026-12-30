import { formatFileSize } from "../../../shared/lib/file-size";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { DialogBackdrop, DownloadIcon } from "../../../shared/ui";
import { useT } from "../../../i18n";
import type { useAppUpdate } from "./AppVersionButton";

export type ReleaseNoteBlock =
	{ kind: "heading"; text: string } | { kind: "list"; items: string[] } | { kind: "paragraph"; text: string };

/** Splits plain or lightweight-Markdown release notes into readable blocks. */
export function parseReleaseNotes(raw?: string): ReleaseNoteBlock[] {
	if (!raw?.trim()) return [];
	const blocks: ReleaseNoteBlock[] = [];
	let list: string[] | null = null;
	const flushList = () => {
		if (list?.length) blocks.push({ kind: "list", items: list });
		list = null;
	};
	for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) {
			flushList();
			continue;
		}
		const heading = trimmed.match(/^#{1,4}\s+(.+)$/);
		if (heading) {
			flushList();
			blocks.push({ kind: "heading", text: heading[1]! });
			continue;
		}
		const bullet = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
		if (bullet) {
			list ??= [];
			list.push(bullet[1]!);
			continue;
		}
		flushList();
		blocks.push({ kind: "paragraph", text: trimmed });
	}
	flushList();
	return blocks;
}

function formatReleaseDate(value?: string): string | null {
	if (!value) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	return date.toISOString().slice(0, 10);
}

export function AppUpdateDialog({
	update,
}: {
	update: Pick<ReturnType<typeof useAppUpdate>, "release" | "busy" | "feedback" | "install" | "closeDialog">;
}) {
	const t = useT();
	const { release, busy, feedback, install, closeDialog } = update;
	const installing = busy === "update.installing" || busy === "update.restarting";
	useEscapeToClose(() => {
		if (!installing) closeDialog();
	});
	if (!release?.latest) return null;

	const blocks = parseReleaseNotes(release.notes);
	const published = formatReleaseDate(release.publishedAt);
	const meta = [
		published ? t("update.publishedAt", { date: published }) : null,
		typeof release.size === "number" && release.size > 0 ? formatFileSize(release.size) : null,
	].filter(Boolean);
	const actionLabel = t(installing ? busy : "update.installNow");

	return (
		<DialogBackdrop onDismiss={() => (!installing ? closeDialog() : undefined)}>
			<div className="dialog update-dialog" role="dialog" aria-modal="true" aria-label={t("update.dialogTitle")}>
				<div className="dialog-header update-dialog-head">
					<span className="update-dialog-title">
						<DownloadIcon size={16} />
						{t("update.dialogTitle")}
					</span>
					<span className="update-dialog-version">
						{t("update.versionRange", { current: release.current, latest: release.latest })}
					</span>
				</div>
				<div className="dialog-body">
					{meta.length > 0 ? <div className="update-dialog-meta">{meta.join(" · ")}</div> : null}
					<div className="update-notes-label">{t("update.notesHeading")}</div>
					<div className="update-notes">
						{blocks.length > 0 ? (
							blocks.map((block, index) => {
								if (block.kind === "heading") {
									return (
										<div className="update-notes-heading" key={index}>
											{block.text}
										</div>
									);
								}
								if (block.kind === "list") {
									return (
										<ul className="update-notes-list" key={index}>
											{block.items.map((item, itemIndex) => (
												<li key={itemIndex}>{item}</li>
											))}
										</ul>
									);
								}
								return (
									<p className="update-notes-paragraph" key={index}>
										{block.text}
									</p>
								);
							})
						) : (
							<p className="update-notes-empty">{t("update.noNotes")}</p>
						)}
					</div>
					{feedback && feedback.message !== "update.upToDate" ? (
						<div className="workspace-error" role="alert">
							{t(feedback.message)}
							{feedback.detail ? `: ${feedback.detail}` : null}
						</div>
					) : null}
				</div>
				<div className="dialog-footer">
					<button type="button" className="text-button" disabled={installing} onClick={closeDialog}>
						{t("update.later")}
					</button>
					<button
						type="button"
						className="primary"
						disabled={busy !== null}
						aria-busy={installing}
						onClick={() => void install()}
					>
						{actionLabel}
					</button>
				</div>
			</div>
		</DialogBackdrop>
	);
}
