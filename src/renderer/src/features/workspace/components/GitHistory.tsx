import { useEffect, useRef, useState } from "react";

import type { GitCommit } from "@shared/protocol/types";

import { useT, formatRelativeTime } from "../../../i18n";
import { CrossIcon, DisclosureIcon, SearchIcon } from "../../../shared/ui";
import { useUiStore } from "../../../app/settings-store";
import { usePiStore } from "../../../app/store";

interface GitHistoryProps {
	/** Newest first, as the main process returned them. */
	commits: GitCommit[];
	openHash: string | null;
	onOpen: (commit: GitCommit) => void;
}

function CommitRows({ commits, openHash, onOpen }: GitHistoryProps) {
	const t = useT();
	const locale = useUiStore((state) => state.locale);
	return commits.map((commit) => {
		const time = formatRelativeTime(commit.date, locale);
		return (
			<button
				key={commit.hash}
				className="git-commit"
				data-open={commit.hash === openHash}
				title={`${commit.subject || t("git.noSubject")}\n${t("git.commitAuthor", {
					author: commit.author,
					time,
				})}\n${t("git.openCommit")}`}
				onClick={() => onOpen(commit)}
			>
				<span className="git-commit-subject">{commit.subject || t("git.noSubject")}</span>
				<span className="git-commit-hash" aria-hidden="true">
					{commit.shortHash}
				</span>
				<span className="git-commit-author">{commit.author}</span>
				<span className="git-commit-time">{time}</span>
			</button>
		);
	});
}

const PAGE_SIZE = 50;

/** Each query and HEAD owns its pages. A late reply cannot replace a newer search. */
function SearchResults({ query, openHash, onOpen }: Omit<GitHistoryProps, "commits"> & { query: string }) {
	const t = useT();
	const cwd = usePiStore((state) => state.cwd);
	const [matches, setMatches] = useState<GitCommit[]>([]);
	const [request, setRequest] = useState({ offset: 0 });
	const [state, setState] = useState<"loading" | "more" | "done" | "error">("loading");

	useEffect(() => {
		let cancelled = false;
		const timer = window.setTimeout(
			async () => {
				try {
					// One extra match tells us whether another page exists without counting the whole log.
					const page = await window.pi.gitLog(cwd, { query, offset: request.offset, limit: PAGE_SIZE + 1 });
					if (cancelled) return;
					if (!page) {
						setState("error");
						return;
					}
					setMatches((prev) => prev.concat(page.slice(0, PAGE_SIZE)));
					setState(page.length > PAGE_SIZE ? "more" : "done");
				} catch {
					if (!cancelled) setState("error");
				}
			},
			request.offset ? 0 : 220,
		);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [cwd, query, request]);

	return (
		<>
			<CommitRows commits={matches} openHash={openHash} onOpen={onOpen} />
			{state === "more" || state === "error" ? (
				<button
					className="git-search-more"
					onClick={() => {
						setState("loading");
						setRequest({ offset: matches.length });
					}}
				>
					{t(state === "error" ? "git.searchFailed" : "git.moreMatches")}
				</button>
			) : state === "loading" || !matches.length ? (
				<div className="git-search-status" role="status">
					{t(state === "loading" ? "git.searching" : "git.noMatches")}
				</div>
			) : null}
		</>
	);
}

/** The log expands below the working tree. Its search button is reachable even when folded. */
export function GitHistory({ commits, openHash, onOpen }: GitHistoryProps) {
	const t = useT();
	const [mode, setMode] = useState<"collapsed" | "recent" | "search">("collapsed");
	const [text, setText] = useState("");
	const trigger = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const searching = mode === "search";
	const expanded = mode !== "collapsed";
	const query = searching ? text.trim() : "";
	const label = t(searching ? "search.close" : "git.searchHistory");

	if (commits.length === 0) return null;

	return (
		<div className="git-history" data-searching={searching}>
			<div className="git-history-toolbar">
				<button
					className="git-history-head"
					aria-expanded={expanded}
					aria-label={t("git.historyToggle")}
					title={t("git.historyToggle")}
					onClick={() => {
						setMode(expanded ? "collapsed" : "recent");
						setText("");
					}}
				>
					<DisclosureIcon expanded={expanded} />
					<span className="git-history-label">{t("git.history")}</span>
					{!query ? (
						<span className="git-history-count" aria-hidden="true">
							{commits.length}
						</span>
					) : null}
				</button>
				<div className="head-actions">
					<button
						ref={trigger}
						className="link-button icon-button"
						title={label}
						aria-label={label}
						aria-expanded={searching}
						onClick={() => {
							setMode(searching ? "recent" : "search");
							setText("");
						}}
					>
						<SearchIcon size={15} />
					</button>
				</div>
			</div>
			{searching ? (
				<div className="git-history-search">
					<input
						ref={input}
						role="searchbox"
						autoFocus
						aria-label={t("git.searchHistory")}
						placeholder={t("git.searchPlaceholder")}
						value={text}
						spellCheck={false}
						onChange={(event) => setText(event.target.value)}
						onKeyDown={(event) => {
							// Escape belongs to the search, even when a diff is open behind it.
							event.stopPropagation();
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Escape") {
								setText("");
								setMode("recent");
								trigger.current?.focus();
							}
							if (event.key === "Enter") list.current?.querySelector<HTMLButtonElement>(".git-commit")?.click();
							if (event.key === "ArrowDown") {
								event.preventDefault();
								list.current?.querySelector<HTMLButtonElement>(".git-commit")?.focus();
							}
						}}
					/>
					{text ? (
						<button
							title={t("git.clearSearch")}
							aria-label={t("git.clearSearch")}
							onClick={() => {
								setText("");
								input.current?.focus();
							}}
						>
							<CrossIcon size={12} />
						</button>
					) : null}
				</div>
			) : null}
			{expanded ? (
				<div className="git-history-list" key={query} ref={list}>
					{query ? (
						<SearchResults key={commits[0]?.hash} query={query} openHash={openHash} onOpen={onOpen} />
					) : (
						<CommitRows commits={commits} openHash={openHash} onOpen={onOpen} />
					)}
				</div>
			) : null}
		</div>
	);
}
