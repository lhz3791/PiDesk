import { memo, type CSSProperties } from "react";

import type { SessionTreeKind, SessionTreeRow } from "@shared/domain/session-tree";

import { formatRelativeTime, useT, type MessageKey } from "../../../i18n";
import { DisclosureIcon, ForkIcon } from "../../../shared/ui";
import { useUiStore } from "../../../app/settings-store";

const KIND_KEYS: Record<SessionTreeKind, MessageKey> = {
	user: "history.kindUser",
	assistant: "history.kindAssistant",
	compaction: "history.kindCompaction",
	branch: "history.kindBranch",
	custom: "history.kindCustom",
};

/** Every row is a rail with a node; the lane moves a fork's subtree to the right. */
function laneStyle(lane: number): CSSProperties {
	return {
		paddingLeft: `${26 + lane * 16}px`,
		"--lane": String(lane),
	} as CSSProperties;
}

/**
 * One row of the history outline.
 *
 * Kept presentational and exported so the outline's contract — the trunk lane,
 * the active path, the leaf marker, which rows may fork and how a turn's tool
 * calls unfold — can be asserted without a browser.
 */
export const HistoryRowView = memo(function HistoryRowView({
	row,
	current,
	expanded = false,
	onToggleSteps,
	onFork,
	onJump,
	jumpTarget,
	onJumpTarget,
}: {
	row: SessionTreeRow;
	current: boolean;
	expanded?: boolean;
	onToggleSteps?: (row: SessionTreeRow) => void;
	onFork?: (row: SessionTreeRow) => void;
	/** Scroll the transcript to this entry; absent when the transcript drops it. */
	onJump?: () => void;
	/** Stable target/callback pair so memoized rows skip re-render on sibling step toggles. */
	jumpTarget?: string;
	onJumpTarget?: (target: string) => void;
}) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const kind = t(KIND_KEYS[row.kind]);
	const time = row.timestamp ? formatRelativeTime(row.timestamp, locale) : "";
	// "You" and "Assistant" are obvious from the node and the text; the other
	// kinds are not, so only they carry a label.
	const showKind = row.kind !== "user" && row.kind !== "assistant";
	const jumpable = Boolean(onJump || (jumpTarget && onJumpTarget));
	const triggerJump = () => {
		if (onJump) onJump();
		else if (jumpTarget && onJumpTarget) onJumpTarget(jumpTarget);
	};

	return (
		<div className="history-entry">
			<div
				className="history-row"
				data-kind={row.kind}
				data-active={row.active ? "true" : undefined}
				data-current={current ? "true" : undefined}
				data-lane-top={row.laneTop ? "true" : "false"}
				data-lane-bottom={row.laneBottom ? "true" : "false"}
				data-steps-open={expanded && row.steps.length > 0 ? "true" : "false"}
				style={laneStyle(row.lane)}
				aria-label={`${kind}: ${row.preview}`}
				title={row.preview || undefined}
				data-jumpable={jumpable ? "true" : undefined}
				role={jumpable ? "button" : undefined}
				tabIndex={jumpable ? 0 : undefined}
				// The row's own controls stop the click, so anything that reaches the row
				// is the row talking: text, the lane rail, the padding. Requiring the
				// event to land on the row itself made the whole line dead but for its
				// gaps, which read as a broken button.
				onClick={
					jumpable
						? (event) => {
								// Dragging across the preview to select it also ends in a click.
								const selection = window.getSelection();
								if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
								triggerJump();
							}
						: undefined
				}
				onKeyDown={
					jumpable
						? (event) => {
								// Keys pressed on the row's own buttons belong to those buttons.
								if (event.target !== event.currentTarget) return;
								if (event.key !== "Enter" && event.key !== " ") return;
								event.preventDefault();
								triggerJump();
							}
						: undefined
				}
			>
				<span className="history-node" aria-hidden="true" />
				{showKind ? (
					<span className="history-kind">
						{kind}
						{row.detail ? ` · ${row.detail}` : ""}
					</span>
				) : null}
				{row.label ? <span className="history-label">{row.label}</span> : null}
				<span className="history-text">
					{row.preview || (row.stepsTotal > 0 ? t("history.toolOnly") : t("history.noPreview"))}
				</span>
				{row.children > 1 ? (
					<span className="history-branch">{t("history.branches", { count: row.children })}</span>
				) : null}
				{row.stepsTotal > 0 ? (
					<button
						className="history-steps-trigger"
						aria-expanded={expanded}
						onClick={(event) => {
							event.stopPropagation();
							onToggleSteps?.(row);
						}}
						title={t("history.stepsTitle")}
					>
						{t("history.steps", { count: row.stepsTotal })}
						<DisclosureIcon expanded={expanded} />
					</button>
				) : null}
				{current ? <span className="history-current">{t("history.current")}</span> : null}
				{/* Before the time, not after it: the timestamp is the row's right edge, so
				    the outline's times line up and a row that cannot fork reserves nothing. */}
				{onFork ? (
					<button
						type="button"
						className="history-fork"
						onClick={(event) => {
							event.stopPropagation();
							onFork(row);
						}}
						title={t("history.forkTitle")}
						aria-label={t("history.forkTitle")}
					>
						<ForkIcon size={12} />
					</button>
				) : null}
				{time ? <span className="history-time">{time}</span> : null}
			</div>
			{expanded && row.steps.length > 0 ? (
				<div
					className="history-step-list"
					style={{ paddingLeft: `${40 + row.lane * 16}px`, "--lane": String(row.lane) } as CSSProperties}
				>
					{row.steps.map((step) => (
						<div className="history-step" key={step.id}>
							<span className="history-step-name">
								{step.name ?? t(step.kind === "bash" ? "history.kindBash" : "history.kindTool")}
							</span>
							<span className="history-step-text">{step.preview || t("history.noPreview")}</span>
						</div>
					))}
					{row.stepsTotal > row.steps.length ? (
						<div className="history-step-more">
							{t("history.stepsMore", { count: row.stepsTotal - row.steps.length })}
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
});
