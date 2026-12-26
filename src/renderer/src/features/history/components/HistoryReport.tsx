import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { SessionTreePayload, SessionTreeRow } from "@shared/domain/session-tree";

import { useT } from "../../../i18n";
import { usePiStore } from "../../../app/store";
import { transcriptTargetForRow, transcriptTargetsForRows } from "../lib/jump";
import { useOutlinePages } from "../lib/outline-pages";
import { HistoryRowView } from "./HistoryRow";

/** The outline may include prompts outside the currently loaded transcript page. */
export function HistoryReport({ tree, onClose }: { tree: SessionTreePayload; onClose: () => void }) {
	const t = useT();
	const forkFromEntry = usePiStore((state) => state.forkFromEntry);
	const focusTranscriptItem = usePiStore((state) => state.focusTranscriptItem);
	const previewSession = usePiStore((state) => state.previewSession);
	const canPreview = usePiStore((state) => state.activeCapabilities.dormantPreview);
	const canFork = usePiStore((state) => state.activeCapabilities.fork);
	const sessionKey = usePiStore((state) => state.activeSessionKey);
	const summary = usePiStore((state) => state.sessions.find((session) => session.path === state.activePath));
	const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(() => new Set());
	const listRef = useRef<HTMLDivElement | null>(null);

	const rows = tree.rows;
	const pages = useOutlinePages(listRef, tree);
	// Saved rows always have a disk fallback. Resolve only the clicked row
	// there, so streaming updates do not re-index an entire conversation.
	const paged = usePiStore((state) => state.transcriptOffset > 0);
	const items = usePiStore((state) => (summary || paged ? undefined : state.items));
	const targets = useMemo(() => items && transcriptTargetsForRows(items, rows), [items, rows]);

	// A long session starts at its live end, where the user came from; opening at
	// the first message of a 200-entry file would hide everything they care about.
	// Only the list moves: scrolling an ancestor would drag the card's own head
	// and hint out of their fixed slots.
	useLayoutEffect(() => {
		const list = listRef.current;
		const current = list?.querySelector<HTMLElement>('[data-current="true"]');
		if (!list || !current) return;
		const listBox = list.getBoundingClientRect();
		const rowBox = current.getBoundingClientRect();
		list.scrollTop += rowBox.top - listBox.top - (list.clientHeight - rowBox.height) / 2;
	}, [tree]);

	const toggleSteps = useCallback((row: SessionTreeRow) => {
		setOpenSteps((current) => {
			const next = new Set(current);
			if (next.has(row.id)) next.delete(row.id);
			else next.add(row.id);
			return next;
		});
	}, []);

	const jump = useCallback(
		async (entryId: string) => {
			onClose();
			const state = usePiStore.getState();
			if (state.activeSessionKey !== sessionKey || state.opening) return;
			const row = rows.find((candidate) => candidate.id === entryId);
			if (!row) return;
			let target = targets?.get(entryId) ?? transcriptTargetForRow(state.items, row);
			if (!target && state.transcriptOffset > 0 && !canPreview) {
				await state.loadEarlierMessages(state.transcriptOffset);
				const current = usePiStore.getState();
				if (current.activeSessionKey !== sessionKey || current.opening) return;
				target = transcriptTargetForRow(current.items, row);
			}
			if (target) focusTranscriptItem(target);
			else if (summary && canPreview) void previewSession(summary, entryId);
			else state.pushNotice("info", t("history.unavailable"));
		},
		[canPreview, focusTranscriptItem, onClose, previewSession, rows, sessionKey, summary, t, targets],
	);

	const fork = useCallback(
		(row: SessionTreeRow) => {
			// Close first: the transcript this card describes is about to be replaced
			// by the fork, and the composer carries the prompt from there.
			onClose();
			if (usePiStore.getState().activeSessionKey === sessionKey) void forkFromEntry(row.id);
		},
		[forkFromEntry, onClose, sessionKey],
	);

	// A branch point is where the history actually forks; a linear session has none,
	// and then the count would only be noise.
	const { prompts, branches, steps } = useMemo(() => {
		let promptCount = 0;
		let branchCount = 0;
		let stepCount = 0;
		for (const row of rows) {
			if (row.kind === "user") promptCount += 1;
			if (row.children > 1) branchCount += 1;
			stepCount += row.stepsTotal;
		}
		return { prompts: promptCount, branches: branchCount, steps: stepCount };
	}, [rows]);

	return (
		<>
			<div className="history-head">
				<span className="history-summary">
					{branches > 0
						? t("history.summary", { prompts, branches, steps })
						: t("history.summaryLinear", { prompts, steps })}
				</span>
			</div>
			<div className="history-list" ref={listRef}>
				{pages.map((page) =>
					page.folded ? (
						<div key={page.start} data-outline-page={page.start} aria-hidden="true" style={{ height: page.height }} />
					) : (
						rows.slice(page.start, page.end).map((row) => {
							const jumpable = Boolean(summary) || paged || targets?.has(row.id);
							return (
								<HistoryRowView
									key={row.id}
									row={row}
									current={row.id === tree.leafId}
									expanded={openSteps.has(row.id)}
									onToggleSteps={toggleSteps}
									onFork={row.forkable && canFork ? fork : undefined}
									jumpTarget={row.id}
									onJumpTarget={jumpable ? jump : undefined}
								/>
							);
						})
					),
				)}
			</div>
		</>
	);
}
