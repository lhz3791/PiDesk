import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { errorMessage } from "@shared/domain/errors";
import type { ModelSummary, ThinkingLevel } from "@shared/protocol/types";

import { ChevronDownIcon } from "../../../shared/ui";
import { useT } from "../../../i18n";
import { useDismissPopover } from "../../../shared/lib/use-dismiss";
import {
	groupModelsByProvider,
	initialModelTab,
	modelDetail,
	modelsForScope,
	scopedModelKeys,
	type ModelTab,
} from "../lib/models";
import { usePiStore } from "../../../app/store";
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
	const hasProviderScope = usePiStore((state) => state.activeHarness === "pi");
	const setModel = usePiStore((state) => state.setModel);
	const setThinkingLevel = usePiStore((state) => state.setThinkingLevel);
	const pushNotice = usePiStore((state) => state.pushNotice);

	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [scopePatterns, setScopePatterns] = useState<string[] | undefined>(undefined);
	const [selectedTab, setSelectedTab] = useState<ModelTab>();
	const panelId = useId();
	const searchRef = useRef<HTMLInputElement>(null);
	const ref = useRef<HTMLDivElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	const close = useCallback(() => setOpen(false), []);
	useDismissPopover(open, ref, close);

	const normalized = query.trim().toLowerCase();

	// Scope lives in settings.json, not in RPC state: read it when the picker
	// opens so a change saved from the provider screen is seen without caching a
	// second copy in the store. A failed read simply leaves the full list.
	useEffect(() => {
		if (!open || kind !== "model") return;
		if (!hasProviderScope) {
			setScopePatterns(undefined);
			return;
		}
		let cancelled = false;
		window.pi.listModelProviders().then(
			(config) => {
				if (!cancelled) setScopePatterns(config.enabledModels);
			},
			() => {
				if (!cancelled) setScopePatterns(undefined);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [open, kind, hasProviderScope]);

	const scopedKeys = useMemo(
		() => (kind === "model" ? scopedModelKeys(scopePatterns, models) : null),
		[kind, scopePatterns, models],
	);
	const tab = selectedTab ?? initialModelTab(scopedKeys, session?.model);
	const changeTab = (next: ModelTab) => {
		setSelectedTab(next);
		setActiveIndex(0);
		if (listRef.current) listRef.current.scrollTop = 0;
		searchRef.current?.focus();
	};

	const groups = useMemo<ModelGroup[]>(() => {
		if (!open || kind !== "model") return [];
		const visible = modelsForScope(models, scopedKeys, tab);
		const filtered = normalized
			? visible.filter((model) => `${model.provider}/${model.id} ${model.name}`.toLowerCase().includes(normalized))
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
		setOpen(true);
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
		if (event.key === "Escape") {
			event.preventDefault();
			close();
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (!optionCount) return;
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
	const title = kind === "model" ? `${current?.provider}/${current?.id}` : t("composer.thinkingLevel");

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
							}}
							onKeyDown={onKeyDown}
						/>
						<div className="picker-list" ref={listRef} role="listbox">
							{kind === "model"
								? groups.map((group) => (
										<div className="picker-group" key={group.provider}>
											<div className="picker-group-label">{group.provider}</div>
											{group.entries.map(({ model, index }) => (
												<button
													key={`${model.provider}/${model.id}`}
													title={`${model.provider}/${model.id}`}
													type="button"
													className="picker-option"
													role="option"
													aria-selected={index === active}
													data-active={index === active}
													data-current={isCurrentModel(model)}
													onMouseEnter={() => setActiveIndex(index)}
													onClick={() => choose(index)}
												>
													<span className="picker-option-label">{model.name || model.id}</span>
													<span className="picker-option-meta">
														{isCurrentModel(model) ? t("picker.current") : modelDetail(model)}
													</span>
												</button>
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
					<span className="picker-hint">{t("picker.hint")}</span>
				</div>
			) : null}
		</div>
	);
});
