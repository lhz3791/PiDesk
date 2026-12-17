/**
 * The editable shape of one model in the provider form.
 *
 * Numbers are kept as text so an empty field stays empty instead of becoming
 * `0` (which would then be rejected as "not positive") and so a half-typed value
 * is not rounded on every keystroke. The conversion, and the messages that come
 * with it, happen in the form; this module stays pure so the tests can drive it.
 */
import type { ModelApi, ProviderModelInput, ProviderModelSummary } from "@shared/protocol/types";

/** One row of the models editor. */
export interface ModelDraft {
	id: string;
	name: string;
	reasoning: boolean;
	image: boolean;
	contextWindow: string;
	maxTokens: string;
	/** Set on fetched rows: whether pi's catalog described them. */
	source?: "catalog" | "endpoint";
}

export const API_OPTIONS: readonly ModelApi[] = [
	"openai-completions",
	"openai-responses",
	"anthropic-messages",
	"google-generative-ai",
];

export function emptyModel(): ModelDraft {
	return { id: "", name: "", reasoning: false, image: false, contextWindow: "", maxTokens: "" };
}

export function draftFromModel(model: ProviderModelSummary): ModelDraft {
	return {
		id: model.id,
		name: model.name ?? "",
		reasoning: model.reasoning,
		image: model.input.includes("image"),
		contextWindow: model.contextWindow ? String(model.contextWindow) : "",
		maxTokens: model.maxTokens ? String(model.maxTokens) : "",
		...(model.source ? { source: model.source } : {}),
	};
}

/**
 * Folds a fetched catalog into the rows being edited.
 *
 * Rows the user already filled keep their values — a tuned context window is
 * theirs, not the endpoint's — empty rows disappear, and models the endpoint
 * adds arrive as new rows after the kept ones. A row a previous fetch left
 * unverified is completed by a later one, blanks only, so fetching again after
 * pi's catalog grew is worth doing.
 */
export function mergeFetchedModels(rows: ModelDraft[], fetched: ProviderModelSummary[]): ModelDraft[] {
	const byId = new Map(fetched.map((model) => [model.id, model]));
	const kept = rows.filter((row) => row.id.trim()).map((row) => completeRow(row, byId.get(row.id.trim())));
	const known = new Set(kept.map((row) => row.id.trim()));
	const added = fetched.filter((model) => !known.has(model.id)).map(draftFromModel);
	return [...kept, ...added];
}

/** Completes a row that only ever had an id; anything typed or confirmed stays. */
function completeRow(row: ModelDraft, fetched: ProviderModelSummary | undefined): ModelDraft {
	if (!fetched || row.source !== "endpoint") return row;
	const fresh = draftFromModel(fetched);
	return {
		...row,
		name: row.name || fresh.name,
		contextWindow: row.contextWindow || fresh.contextWindow,
		maxTokens: row.maxTokens || fresh.maxTokens,
		reasoning: row.reasoning || fresh.reasoning,
		image: row.image || fresh.image,
		source: fresh.source,
	};
}

/** A model as the save call needs it; `null` marks a row with no id. */
export function modelInput(draft: ModelDraft): ProviderModelInput | null {
	const id = draft.id.trim();
	if (!id) return null;
	return {
		id,
		...(draft.name.trim() ? { name: draft.name.trim() } : {}),
		reasoning: draft.reasoning,
		input: draft.image ? ["text", "image"] : ["text"],
		...(draft.contextWindow.trim() ? { contextWindow: Number(draft.contextWindow) } : {}),
		...(draft.maxTokens.trim() ? { maxTokens: Number(draft.maxTokens) } : {}),
	};
}

/**
 * Whether the text is a usable positive integer.
 *
 * A number field that reaches the document as `NaN` makes the whole file
 * invalid, and pi then drops every provider in it, so this is checked before the
 * save rather than left to JSON.
 */
export function isTokenCount(text: string): boolean {
	if (!text.trim()) return true;
	const value = Number(text);
	return Number.isInteger(value) && value > 0;
}
