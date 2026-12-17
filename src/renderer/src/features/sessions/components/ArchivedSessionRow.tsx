import { type CSSProperties, memo, useCallback, useRef } from "react";

import type { SessionSummary } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { sessionRowHint } from "../lib/session-title";
import { RowMenu, SelectingSessionRow, SessionRowText } from "./SessionRow";

/**
 * Inline rename field. Kept small and local so the list does not need a separate
 * modal for what is a single short string.
 */
export function RenameField({
	initial,
	onCommit,
	onCancel,
}: {
	initial: string;
	onCommit: (value: string) => void;
	onCancel: () => void;
}) {
	const ref = useRef<HTMLInputElement | null>(null);
	const t = useT();

	/** Focus and select once, when the field appears. */
	const focusOnMount = useCallback((node: HTMLInputElement | null) => {
		ref.current = node;
		if (!node) return;
		node.focus();
		node.select();
	}, []);

	return (
		<input
			ref={focusOnMount}
			className="rename-field"
			defaultValue={initial}
			aria-label={t("sidebar.sessionName")}
			onClick={(event) => event.stopPropagation()}
			onKeyDown={(event) => {
				event.stopPropagation();
				if (event.key === "Enter") onCommit(event.currentTarget.value);
				if (event.key === "Escape") onCancel();
			}}
			onBlur={(event) => onCommit(event.currentTarget.value)}
		/>
	);
}

interface ArchivedRowProps {
	entry: SessionSummary;
	title: string;
	depth: number;
	parentTitle?: string;
	previewed: boolean;
	selecting: boolean;
	selected: boolean;
	ready: boolean;
}

/** One archived session row, which opens a read-only preview. */
export const ArchivedSessionRow = memo(function ArchivedSessionRow({
	entry,
	title,
	depth,
	parentTitle,
	previewed,
	selecting,
	selected,
	ready,
}: ArchivedRowProps) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const toggleSelection = usePiStore((state) => state.toggleSelection);
	const restoreOne = usePiStore((state) => state.restoreOne);
	const deleteOne = usePiStore((state) => state.deleteOne);
	const previewSession = usePiStore((state) => state.previewSession);

	if (selecting) {
		return (
			<SelectingSessionRow
				entry={entry}
				locale={locale}
				title={title}
				selected={selected}
				onToggle={(range) => toggleSelection(entry.path, { range })}
				indent={Math.min(depth, 3) * 10}
				forked={depth > 0}
				archived
			/>
		);
	}

	const hint = `${sessionRowHint(entry, title, locale)}\n${t("sidebar.preview")}${
		parentTitle ? `\n${t("sidebar.forkedFrom", { title: parentTitle })}` : ""
	}`;
	return (
		<div
			className="session-row"
			data-archived="true"
			data-active={previewed}
			style={depth > 0 ? ({ "--fork-indent": `${Math.min(depth, 3) * 10}px` } as CSSProperties) : undefined}
			onClick={() => void previewSession(entry)}
		>
			{/* The title opens the read-only preview: the archived conversation is
			    readable without being resumed or moved back. */}
			<button className="session-open" aria-pressed={previewed} title={hint}>
				<SessionRowText entry={entry} locale={locale} title={title} forked={depth > 0} />
			</button>
			<RowMenu
				onRestore={() => void restoreOne(entry.path)}
				onDelete={() => void deleteOne(entry.path)}
				disabled={!ready}
			/>
		</div>
	);
});
