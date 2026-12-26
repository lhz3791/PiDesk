import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { scopeModelKey } from "@shared/domain/model-scope";
import { errorMessage } from "@shared/domain/errors";
import type { ModelSummary, ThinkingLevel } from "@shared/protocol/types";

import { ChevronDownIcon } from "../../../shared/ui";
import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import { groupModelsByProvider, initialModelTab, modelsForScope, type ModelTab } from "../lib/models";
import { usePiStore } from "../../../app/store";
import { ModelFavorite, useModelFavorites } from "./ModelFavorite";
import { ModelScopeTabs } from "./ModelScopeTabs";

export type SessionConfigKind = "model" | "thinking";

interface ModelGroup {
	provider: string;
	entries: Array<{ model: ModelSummary; index: number }>;
}

/** Keep the pickers independent of composer keystrokes. */
export const SessionConfigControl = memo(function SessionConfigControl({ kind }: { kind: SessionConfigKind }) {
	const t = useT();
	const session = usePiStore((state) => state.session);
	const models = usePiStore((state) => state.models);
	const thinkingLevels = usePiStore((state) => state.thinkingLevels);
	const harness = usePiStore((state) => state.activeHarness);
	const supportsFavorites = harness === "pi" || harness === "opencode";
	const sessionKey = usePiStore((state) => state.activeSessionKey);
	const setModel = usePiStore((state) => state.setModel);
	const setThinkingLevel = usePiStore((state) => state.setThinkingLevel);
	const pushNotice = usePiStore((state) => state.pushNotice);

	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [keyboardNavigation, setKeyboardNavigation] = useState(false);
	const [selectedTab, setSelectedTab] = useState<ModelTab>();
	const panelId = useId();
	const searchRef = useRef<HTMLInputElement>(null);
	const ref = useRef<HTMLDivElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	const favorites = useModelFavorites(open && kind === "model" && supportsFavorites ? sessionKey : undefined);
	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	const normalized = query.trim().toLowerCase();

	const scopedKeys = favorites?.keys.length ? favorites.keys : null;
	const tab = scopedKeys ? (selectedTab ?? initialModelTab(scopedKeys, session?.model)) : "all";
	const changeTab = (next: ModelTab) => {
		setSelectedTab(next);
		setActiveIndex(0);
		setKeyboardNavigation(false);
		if (listRef.current) listRef.current.scrollTop = 0;
		searchRef.current?.focus();
	};

	const groups = useMemo<ModelGroup[]>(() => {
		if (!open || kind !== "model") return [];
		const visible = modelsForScope(models, scopedKeys, tab);
		const filtered = normalized
			? visible.filter((model) => {
					const label = model.providerName ? `${model.providerName} / ${model.name}` : model.name;
					return `${model.provider}/${model.id} ${label}`.toLowerCase().includes(normalized);
				})
			: visible;
		let index = 0;
		return groupModelsByProvider(filtered).map(([provider, entries]) => ({
			provider,
			entries: entries.map((model) => ({ model, index: index++ })),
		}));
	}, [open, kind, models, normalized, scopedKeys, tab]);

	const levels = useMemo(
		() =>
			kind !== "thinking"
				? []
				: normalized
					? thinkingLevels.filter((level) => level.includes(normalized))
					: thinkingLevels,
		[kind, normalized, thinkingLevels],
	);

	const optionCount =
		kind === "model" ? groups.reduce((count, group) => count + group.entries.length, 0) : levels.length;
	// Filtering can shrink the list under the highlighted row; clamp instead of
	// storing a second source of truth in an effect.
	const active = optionCount ? Math.min(activeIndex, optionCount - 1) : 0;

	useEffect(() => {
		listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
	}, [active]);

	// A closed popover keeps its query, so the next open would start pre-filtered by
	// a search the user has already forgotten writing.
	const toggle = () => {
		if (open) {
			close();
			return;
		}
		setQuery("");
		setSelectedTab(undefined);
		setActiveIndex(0);
		setKeyboardNavigation(false);
		setOpen(true);
	};

	const focusRow = (index: number) => {
		setKeyboardNavigation(false);
		setActiveIndex(index);
	};

	const toggleFavorite = (model: ModelSummary) => {
		if (!favorites || favorites.saving) return;
		// Keep the current list open when adding the first favorite.
		setSelectedTab(tab);
		void favorites.toggle(model);
		searchRef.current?.focus();
	};

	const choose = (index: number) => {
		if (kind === "model") {
			const model = groups.flatMap((group) => group.entries)[index]?.model;
			if (!model) return;
			close();
			void setModel(model.provider, model.id).catch((error) => pushNotice("error", errorMessage(error)));
			return;
		}
		const level = levels[index];
		if (!level) return;
		close();
		void setThinkingLevel(level).catch((error) => pushNotice("error", errorMessage(error)));
	};

	const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (favorites && event.ctrlKey && event.key.toLowerCase() === "f") {
			event.preventDefault();
			event.stopPropagation();
			const model = groups.flatMap((group) => group.entries)[active]?.model;
			if (model) toggleFavorite(model);
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			close();
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (!optionCount) return;
			setKeyboardNavigation(true);
			const delta = event.key === "ArrowDown" ? 1 : -1;
			setActiveIndex((active + delta + optionCount) % optionCount);
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			choose(active);
		}
	};

	const current = session?.model ?? null;
	if (!session || (kind === "model" && !current)) return null;

	const isCurrentModel = (model: ModelSummary) =>
		current !== null && current.provider === model.provider && current.id === model.id;

	const emptyMessage = kind === "model" && models.length === 0 ? t("composer.noModels") : t("picker.noResults");
	const label = kind === "model" ? ((current?.name || current?.id) ?? "") : session.thinkingLevel;
	const title = kind === "model" ? label : t("composer.thinkingLevel");

	return (
		<div className="session-config-control" data-kind={kind} ref={ref}>
			<button
				type="button"
				className={kind === "model" ? "status-model" : "status-level"}
				data-open={open ? "true" : "false"}
				onClick={toggle}
				aria-haspopup="dialog"
				aria-expanded={open}
				title={title}
			>
				<span>{label}</span>
				<ChevronDownIcon size={11} />
			</button>
			{open ? (
				<div
					className="session-config-popover"
					data-kind={kind}
					role="dialog"
					aria-label={kind === "model" ? t("composer.model") : t("composer.thinkingLevel")}
				>
					{scopedKeys ? <ModelScopeTabs tab={tab} panelId={panelId} onChange={changeTab} /> : null}
					<div
						className="picker-panel"
						id={panelId}
						role={scopedKeys ? "tabpanel" : undefined}
						aria-labelledby={scopedKeys ? `${panelId}-${tab}` : undefined}
					>
						<input
							ref={searchRef}
							autoFocus
							value={query}
							placeholder={kind === "model" ? t("picker.searchModels") : t("picker.searchLevels")}
							onChange={(event) => {
								setQuery(event.target.value);
								setActiveIndex(0);
								setKeyboardNavigation(false);
							}}
							onKeyDown={onKeyDown}
						/>
						<div className="picker-list" ref={listRef} role={favorites ? "group" : "listbox"}>
							{kind === "model"
								? groups.map((group) => (
										<div className="picker-group" key={group.provider}>
											<div className="picker-group-label">{group.provider}</div>
											{group.entries.map(({ model, index }) => (
												<div
													key={scopeModelKey(model)}
													className={favorites ? "picker-favorite-row" : undefined}
													data-keyboard={keyboardNavigation && index === active}
													onMouseEnter={() => focusRow(index)}
													onMouseMove={keyboardNavigation ? () => focusRow(index) : undefined}
													onFocus={() => focusRow(index)}
												>
													<button
														title={model.name || undefined}
														type="button"
														className="picker-option"
														role={favorites ? undefined : "option"}
														aria-selected={favorites ? undefined : index === active}
														aria-current={isCurrentModel(model) ? "true" : undefined}
														data-active={index === active}
														data-current={isCurrentModel(model)}
														onClick={() => choose(index)}
													>
														<span className="picker-option-label">{model.name || model.id}</span>
													</button>
													{favorites ? (
														<ModelFavorite
															name={model.name}
															selected={favorites.keys.includes(scopeModelKey(model))}
															saving={favorites.saving}
															onToggle={() => toggleFavorite(model)}
														/>
													) : null}
												</div>
											))}
										</div>
									))
								: levels.map((level: ThinkingLevel, index: number) => (
										<button
											key={level}
											type="button"
											className="picker-option"
											role="option"
											aria-selected={index === active}
											data-active={index === active}
											data-current={session.thinkingLevel === level}
											onMouseEnter={() => setActiveIndex(index)}
											onClick={() => choose(index)}
										>
											<span className="picker-option-label">{level}</span>
											{session.thinkingLevel === level ? (
												<span className="picker-option-meta">{t("picker.current")}</span>
											) : null}
										</button>
									))}
							{optionCount === 0 ? <div className="picker-empty">{emptyMessage}</div> : null}
						</div>
					</div>
					<span className="picker-hint">{t(favorites ? "picker.favoriteHint" : "picker.hint")}</span>
				</div>
			) : null}
		</div>
	);
});
