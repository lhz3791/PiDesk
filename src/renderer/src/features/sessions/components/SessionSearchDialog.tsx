import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";
import { formatRelativeTime, useT } from "../../../i18n";
import { SearchIcon } from "../../../shared/ui";
import { projectListings } from "../lib/project-tree";
import { filterSessionTitles, sessionSearchRows } from "../lib/session-search";
import { useActiveSessionTitle } from "../lib/use-session-title";

export function SessionSearchDialog({ onClose, onNavigate }: { onClose: () => void; onNavigate: () => void }) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	const workspaceOrder = usePiStore((state) => state.workspaceOrder);
	const workspaces = usePiStore((state) => state.workspaces);
	const activeWorkspaceKey = usePiStore((state) => state.activeWorkspaceKey);
	const sessions = usePiStore((state) => state.sessions);
	const archivedSessions = usePiStore((state) => state.archivedSessions);
	const archive = usePiStore((state) => state.archiveOpen);
	const activePath = usePiStore((state) => state.activePath);
	const previewPath = usePiStore((state) => state.sessionPreview?.summary.path);
	const activeTitle = useActiveSessionTitle();
	const rows = useMemo(() => {
		const listings = projectListings({ workspaceOrder, workspaces, activeWorkspaceKey, sessions, archivedSessions });
		return sessionSearchRows(listings, archive, activePath, activeTitle, locale);
	}, [
		workspaceOrder,
		workspaces,
		activeWorkspaceKey,
		sessions,
		archivedSessions,
		archive,
		activePath,
		activeTitle,
		locale,
	]);
	const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }), [locale]);
	const dialog = useRef<HTMLDialogElement>(null);
	const selected = useRef(false);
	const list = useRef<HTMLDivElement>(null);
	const [query, setQuery] = useState("");
	const [cursor, setCursor] = useState(-1);
	const matches = useMemo(() => filterSessionTitles(rows, query), [rows, query]);
	const index = Math.min(cursor, matches.length - 1);
	const [now] = useState(Date.now);

	useLayoutEffect(() => {
		const node = dialog.current!;
		const trigger = document.activeElement;
		node.showModal();
		return () => {
			node.close();
			// WebKit restores focus to the launcher on close. Keep that for Escape,
			// but release it when the user has chosen a conversation.
			if (selected.current && trigger instanceof HTMLButtonElement && document.activeElement === trigger) {
				trigger.blur();
			}
		};
	}, []);
	useEffect(() => {
		window.addEventListener("blur", onClose);
		return () => window.removeEventListener("blur", onClose);
	}, [onClose]);

	const choose = (i: number) => {
		const result = matches[i];
		if (!result) return;
		selected.current = true;
		onClose();
		onNavigate();
		const store = usePiStore.getState();
		if (archive) {
			if (previewPath !== result.entry.path) void store.previewSession(result.entry);
		} else void store.openWorkspaceSession(result.key, result.entry.path);
	};

	return (
		<dialog
			className="session-search"
			ref={dialog}
			aria-label={t("sidebar.search")}
			onCancel={onClose}
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) onClose();
			}}
			onKeyDown={(event) => {
				event.stopPropagation();
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Enter") {
					event.preventDefault();
					choose(Math.max(0, index));
				}
				if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
				event.preventDefault();
				if (!matches.length) return;
				const next =
					event.key === "ArrowDown" ? (index + 1) % matches.length : index <= 0 ? matches.length - 1 : index - 1;
				setCursor(next);
				list.current?.children[next]?.scrollIntoView({ block: "nearest" });
			}}
		>
			<div
				onMouseDown={(event) => {
					// Keep focus in the field until a result's click has been delivered.
					if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
				}}
			>
				<label className="session-search-field">
					<SearchIcon size={15} />
					<input
						role="combobox"
						aria-label={t("sidebar.search")}
						aria-controls="session-results"
						aria-expanded="true"
						aria-activedescendant={index >= 0 ? "session-result-" + index : undefined}
						placeholder={t("sidebar.search")}
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setCursor(event.target.value.trim() ? 0 : -1);
							if (list.current) list.current.scrollTop = 0;
						}}
					/>
				</label>
				<div
					className="session-results"
					ref={list}
					id="session-results"
					role="listbox"
					aria-label={t("sidebar.search")}
				>
					{matches.map(({ label, entry, title, time }, i) => (
						<div
							key={entry.path}
							id={"session-result-" + i}
							className="session-result"
							role="option"
							aria-selected={i === index}
							aria-current={entry.path === (archive ? previewPath : (previewPath ?? activePath)) ? "true" : undefined}
							onMouseMove={() => setCursor(i)}
							onClick={() => choose(i)}
						>
							<span className="session-result-icon" aria-hidden="true">
								{Array.from(label)[0]?.toUpperCase()}
							</span>
							<span className="session-result-title">{title}</span>
							<span className="session-result-project">{label}</span>
							<time dateTime={entry.modified}>
								{time && now - time >= 7 * 86400000
									? dateFormat.format(time)
									: formatRelativeTime(entry.modified, locale, now)}
							</time>
						</div>
					))}
				</div>
				{!matches.length ? (
					<div className="session-search-empty" role="status">
						{t("sidebar.noMatches")}
					</div>
				) : null}
			</div>
		</dialog>
	);
}
