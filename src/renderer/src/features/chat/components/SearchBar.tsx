import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { readOnlySession } from "../../../app/session-harness";
import { usePiStore } from "../../../app/store";
import { useT } from "../../../i18n";
import { ChevronDownIcon, ChevronUpIcon, CrossIcon } from "../../../shared/ui";
import { matchAt, searchTranscript } from "../model";
import { useSearchHighlights } from "../lib/search-dom";

export interface SearchBarViewProps {
	query: string;
	/** Occurrences across the transcript; drives the counter between the arrows. */
	total: number;
	/** The current occurrence, 0-based; clamped by the caller. */
	index: number;
	inputRef?: RefObject<HTMLInputElement | null>;
	onQueryChange(query: string): void;
	onPrevious(): void;
	onNext(): void;
	onClose(): void;
}

/**
 * The find bar's markup, presentational so the static test can render it
 * without a store.
 */
export function SearchBarView({
	query,
	total,
	index,
	inputRef,
	onQueryChange,
	onPrevious,
	onNext,
	onClose,
}: SearchBarViewProps) {
	const t = useT();
	const counter = total === 0 ? (query ? t("search.noMatches") : "") : `${index + 1} / ${total}`;
	const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			event.preventDefault();
			if (event.shiftKey) onPrevious();
			else onNext();
		} else if (event.key === "Escape") {
			event.preventDefault();
			onClose();
		}
	};
	return (
		<div className="search-bar" role="search">
			<input
				ref={inputRef}
				className="search-bar-input"
				type="text"
				value={query}
				placeholder={t("search.placeholder")}
				onChange={(event) => onQueryChange(event.target.value)}
				onKeyDown={onKeyDown}
				autoFocus
				spellCheck={false}
				aria-label={t("search.placeholder")}
			/>
			<span className="search-bar-count">{counter}</span>
			<button
				type="button"
				className="search-bar-button"
				onClick={onPrevious}
				title={t("search.previous")}
				aria-label={t("search.previous")}
			>
				<ChevronUpIcon />
			</button>
			<button
				type="button"
				className="search-bar-button"
				onClick={onNext}
				title={t("search.next")}
				aria-label={t("search.next")}
			>
				<ChevronDownIcon />
			</button>
			<button
				type="button"
				className="search-bar-button"
				onClick={onClose}
				title={t("search.close")}
				aria-label={t("search.close")}
			>
				<CrossIcon />
			</button>
		</div>
	);
}

/**
 * Mounted only while the find bar is open so closing it tears down the
 * transcript `items` subscription and the DOM `MutationObserver` completely.
 */
function ActiveSearchBar({
	container,
	query,
	onQueryChange,
	onClose,
}: {
	container: RefObject<Element | null>;
	query: string;
	onQueryChange(next: string): void;
	onClose(): void;
}) {
	const items = usePiStore((state) => readOnlySession(state)?.items ?? state.items);
	const focusTranscriptItem = usePiStore((state) => state.focusTranscriptItem);
	const [index, setIndex] = useState(0);
	const [navigateNonce, setNavigateNonce] = useState(0);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const search = useMemo(() => searchTranscript(items, query), [items, query]);
	const current = Math.min(index, Math.max(0, search.total - 1));
	const active = useMemo(() => matchAt(search, current), [search, current]);
	useSearchHighlights(container, query, active, navigateNonce);

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	const step = (delta: number) => {
		if (search.total === 0) return;
		const next = (current + delta + search.total) % search.total;
		setIndex(next);
		setNavigateNonce((nonce) => nonce + 1);
		const itemId = matchAt(search, next)?.itemId;
		if (itemId) focusTranscriptItem(itemId);
	};

	return (
		<SearchBarView
			query={query}
			total={search.total}
			index={current}
			inputRef={inputRef}
			onQueryChange={(next) => {
				onQueryChange(next);
				setIndex(0);
			}}
			onPrevious={() => step(-1)}
			onNext={() => step(1)}
			onClose={onClose}
		/>
	);
}

/** The transcript's find bar: mounted whenever the view is, open via ⌘/Ctrl+F. */
export function SearchBar({ container }: { container: RefObject<Element | null> }) {
	const open = usePiStore((state) => state.searchOpen);
	const closeSearch = usePiStore((state) => state.closeSearch);
	// The query survives closing so ⌘F reopens where the search left off without
	// keeping a store subscription or DOM MutationObserver alive while closed.
	const [query, setQuery] = useState("");
	if (!open) return null;
	return <ActiveSearchBar container={container} query={query} onQueryChange={setQuery} onClose={closeSearch} />;
}
