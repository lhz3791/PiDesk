import { useEffect, useMemo, useRef, useState } from "react";

import type { WorkspaceBrowse } from "@shared/protocol/types";

import { useT } from "../../../i18n";
import { lastPathSegment } from "../../../shared/lib/path";
import { ArrowUpIcon, CrossIcon, DialogBackdrop, FolderIcon } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";

/** Trailing slashes only look different; `/w/` and `/w` are the same folder. */
function trimSlashes(path: string): string {
	return path.trim().replace(/(.)\/+$/, "$1");
}

/** Two spellings of one folder, as far as a chip and the path field can tell. */
function sameFolder(a: string, b: string): boolean {
	return trimSlashes(a) === trimSlashes(b);
}

/** The segment being typed, which is what the completion candidates extend. */
function lastSegment(path: string): string {
	return path.split(/[/\\]/).at(-1) ?? "";
}

/**
 * Workspace switcher.
 *
 * Folders are browsed here, not through the system picker: GNOME's chooser hands
 * back the folder it was opened in instead of the one the user navigated to, so
 * confirming after going up stayed in the old workspace. What this dialog shows in
 * the path field is exactly what "Open this folder" starts pi in.
 */
export function WorkspaceDialog() {
	const open = usePiStore((state) => state.workspaceDialogOpen);
	const cwd = usePiStore((state) => state.cwd);
	const close = usePiStore((state) => state.closeWorkspaceDialog);

	if (!open) return null;
	// Keyed by the open folder: the draft always starts where the app is, not where
	// a previous attempt or a removed folder left it.
	return <WorkspaceDialogBody key={cwd} cwd={cwd} onClose={close} />;
}

function WorkspaceDialogBody({ cwd, onClose }: { cwd: string; onClose: () => void }) {
	const t = useT();
	const openWorkspace = usePiStore((state) => state.openWorkspace);
	const workspaces = usePiStore((state) => state.workspaces);

	const [draft, setDraft] = useState(cwd);
	const [browse, setBrowse] = useState<WorkspaceBrowse | null>(null);
	const [recents, setRecents] = useState<string[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [note, setNote] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	// A slow readdir must not overwrite a newer one: only the latest path wins.
	const browseRequest = useRef(0);

	/**
	 * The path field drives the box, so its rows always belong to the path on
	 * screen: the folder's subfolders, or the folders that would complete a path
	 * that is not a folder yet. Typing waits a moment and stays quiet on
	 * half-typed paths.
	 */
	useEffect(() => {
		const request = ++browseRequest.current;
		const timer = setTimeout(() => {
			void window.pi.browseWorkspace(draft).then(
				(next) => {
					if (request !== browseRequest.current || !next) return;
					setBrowse(next);
				},
				() => undefined,
			);
		}, 120);
		return () => clearTimeout(timer);
	}, [draft]);

	useEffect(() => {
		let cancelled = false;
		void window.pi.listWorkspaces().then(
			(list) => {
				if (!cancelled) setRecents(list);
			},
			() => undefined,
		);
		return () => {
			cancelled = true;
		};
	}, []);

	/** Puts `path` in the field; the listing effect follows it. */
	const show = (path: string) => {
		setDraft(path);
		setError(null);
		setNote(null);
	};

	/**
	 * The × on a chip drops it from the remembered list. The row goes at once, but
	 * the list the main process returns is what stays: it is the stored truth, and
	 * it drops entries that disappeared from disk in the meantime.
	 */
	const forget = (path: string) => {
		setRecents((list) => list.filter((entry) => entry !== path));
		void window.pi.forgetWorkspace(path).then(setRecents, () => undefined);
	};

	/** Opens `target` (the field's path by default) as the workspace. */
	const enter = async (target: string = draft) => {
		if (busy) return;
		const result = await window.pi.resolveWorkspace(target).catch(() => null);
		if (!result) return;
		if (!result.ok) {
			const reason = result.reason === "missing" ? "workspace.missing" : "workspace.notDirectory";
			setError(t(reason, { path: target.trim() }));
			setNote(null);
			return;
		}
		setError(null);
		setNote(null);
		setBusy(true);
		try {
			await openWorkspace(result.cwd);
		} finally {
			setBusy(false);
		}
	};

	/**
	 * Completion for the text in the field, not for the previous keystroke: an answer
	 * that arrives late would otherwise fill in the wrong folder.
	 */
	const completion = browse && browse.completion.prefix === lastSegment(draft.trim()) ? browse.completion : null;

	const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Escape") {
			event.preventDefault();
			onClose();
			return;
		}
		if (event.key === "Tab") {
			if (!completion?.common) return;
			event.preventDefault();
			show(completion.common);
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			void enter();
		}
	};

	// An open folder is a valid choice: `openWorkspace` focuses it instead of
	// restarting pi, so the button stays enabled and the note says what it does.
	const alreadyOpen = useMemo(
		() => Object.values(workspaces).some((entry) => sameFolder(entry.cwd, draft)),
		[workspaces, draft],
	);
	const listing = browse?.listing ?? null;
	// Only worth showing while the typed path is not a folder: once it is, the box
	// browses inside it instead of guessing at names.
	const suggestions = listing ? [] : (completion?.matches ?? []);
	// A remote home can be a dead end (nothing but dot-folders) and the path field is
	// the only other way out, so walking up to `/` has to be one click.
	const parent = listing?.parent ?? null;

	return (
		<DialogBackdrop onDismiss={onClose}>
			<div className="dialog workspace-dialog">
				<div className="dialog-header">{t("workspace.title")}</div>
				<div className="dialog-body">
					<div className="workspace-path-row">
						<input
							autoFocus
							spellCheck={false}
							value={draft}
							onChange={(event) => {
								setDraft(event.target.value);
								setError(null);
								setNote(null);
							}}
							onKeyDown={onKeyDown}
						/>
					</div>
					{error ? <div className="workspace-error">{error}</div> : null}
					{note ? <div className="workspace-note">{note}</div> : null}
					{!error && !note && alreadyOpen ? <div className="workspace-note">{t("workspace.alreadyOpen")}</div> : null}
					{/* Always rendered: the box has a fixed height, so the dialog does not resize
					    while the first listing loads or as folders come and go. */}
					<div className="workspace-folders">
						<div className="workspace-folder-list">
							{listing ? (
								<>
									{parent ? (
										<button
											className="workspace-folder workspace-folder-up"
											title={parent}
											onClick={() => show(parent)}
										>
											<ArrowUpIcon />
											<span className="workspace-folder-name">{t("workspace.parent")}</span>
										</button>
									) : null}
									{listing.folders.map((entry) => (
										<button
											key={entry.path}
											className="workspace-folder"
											title={entry.path}
											onClick={() => show(entry.path)}
										>
											<FolderIcon size={15} />
											<span className="workspace-folder-name">{entry.name}</span>
										</button>
									))}
								</>
							) : (
								suggestions.map((path) => {
									const name = lastPathSegment(path);
									const typed = completion?.prefix.length ?? 0;
									return (
										<button key={path} className="workspace-folder" title={path} onClick={() => show(path)}>
											<FolderIcon size={15} />
											<span className="workspace-folder-name">
												<span className="workspace-folder-typed">{name.slice(0, typed)}</span>
												{name.slice(typed)}
											</span>
										</button>
									);
								})
							)}
							{listing && listing.folders.length === 0 ? (
								<div className="workspace-empty">{t("workspace.empty")}</div>
							) : null}
							{!listing && completion && suggestions.length === 0 ? (
								<div className="workspace-empty">{t("workspace.noMatches")}</div>
							) : null}
							{listing?.truncated ? <div className="workspace-empty">{t("workspace.truncated")}</div> : null}
						</div>
						{suggestions.length > 0 && completion?.common ? (
							<div className="workspace-hint">{t("workspace.tabHint")}</div>
						) : null}
					</div>
					{recents.length > 0 ? (
						<div className="workspace-recents">
							<span className="workspace-recents-label">{t("workspace.recent")}</span>
							{recents.map((entry) => {
								// The chip follows the path field rather than the open workspace: a click
								// selects the folder, and a highlight stuck on the old one read as ignored.
								const selected = sameFolder(entry, draft);
								// Selecting is the first click, so a second one on the highlighted chip is
								// the confirmation it stands for: the folder opens without leaving the row.
								return (
									<span key={entry} className="workspace-recent" data-current={selected}>
										<button
											className="workspace-recent-open"
											title={entry}
											onClick={() => (selected ? void enter(entry) : show(entry))}
										>
											{lastPathSegment(entry)}
										</button>
										<button
											className="workspace-recent-remove"
											title={t("workspace.forget")}
											aria-label={t("workspace.forget")}
											onClick={() => forget(entry)}
										>
											<CrossIcon size={9} />
										</button>
									</span>
								);
							})}
						</div>
					) : null}
				</div>
				<div className="dialog-footer">
					<button className="text-button" onClick={onClose}>
						{t("dialog.cancel")}
					</button>
					<button className="primary" onClick={() => void enter()} disabled={busy}>
						{t("workspace.open")}
					</button>
				</div>
			</div>
		</DialogBackdrop>
	);
}
