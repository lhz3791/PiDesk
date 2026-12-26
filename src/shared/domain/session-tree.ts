/**
 * The stored session as the history tree the dialog draws.
 *
 * pi keeps a session as an append-only tree of entries linked by `id`/`parentId`
 * (`docs/session-format.md`), so branches, compaction checkpoints and labels are
 * all recoverable from the file. Both sources the app has — pi's `get_entries`
 * RPC for an open session and the JSONL file for anything else — produce the same
 * entry shapes, so the tree is built here once and stays pure.
 *
 * The rows are an outline of the conversation, not a dump of the entry log:
 * a turn's tool calls are folded into `steps` on the message that made them, and
 * only real forks leave the trunk (see `lane`). A long agentic run therefore
 * stays one screen of questions and answers instead of a staircase of shell calls.
 */
import { textOfContent } from "./content";

/** Displayed row kinds; the renderer owns their translated names. */
export type SessionTreeKind = "user" | "assistant" | "compaction" | "branch" | "custom";

/** A tool call belongs to the message that made it, not to a row of its own. */
type SessionTreeStepKind = "tool" | "bash";

interface SessionTreeStep {
	id: string;
	kind: SessionTreeStepKind;
	/** Tool name for a call; absent when only the stored result names it. */
	name?: string;
	preview: string;
}

/**
 * The part of a stored session entry the tree reads.
 *
 * Entry types share one interface instead of a discriminated union: the file and
 * the RPC are read as untyped JSON, so the builder validates as it goes rather
 * than trusting a cast at the boundary.
 */
export interface SessionTreeEntry {
	/** A projected row without a native message ID cannot be a branch point. */
	forkable?: boolean;
	id: string;
	parentId?: string | null;
	type: string;
	timestamp?: string;
	message?: {
		role?: string;
		timestamp?: number;
		content?: unknown;
		stopReason?: string;
		errorMessage?: string;
		toolName?: string;
		command?: string;
		toolCallId?: string;
	};
	summary?: unknown;
	customType?: unknown;
	targetId?: unknown;
	label?: unknown;
	content?: unknown;
}

/** One line of the outline, already in the order it is drawn. */
export interface SessionTreeRow {
	id: string;
	/** 0 is the trunk; a fork's second child opens a lane to the right. */
	lane: number;
	/** A rail is drawn through the row when the lane continues above/below it. */
	laneTop: boolean;
	laneBottom: boolean;
	kind: SessionTreeKind;
	/** Custom entry type, when the row is an extension message. */
	detail?: string;
	/** Single-line text from the entry, whitespace collapsed and bounded. */
	preview: string;
	timestamp?: string;
	/** The live transcript uses message creation time, not the entry write time. */
	messageTimestamp?: number;
	/** A bookmark set in pi, which only pi's own tree can create. */
	label?: string;
	/** The entry lies on the path from the root to pi's current leaf. */
	active: boolean;
	/** Only a user message is a fork point pi can branch from. */
	forkable: boolean;
	/** Conversation children; two or more means the history forks here. */
	children: number;
	/** Tool calls this message made, in call order. */
	steps: SessionTreeStep[];
	/** The full number of steps when `steps` was capped. */
	stepsTotal: number;
}

interface SessionTree {
	rows: SessionTreeRow[];
	/** The leaf resolved to the nearest visible row, for the "you are here" mark. */
	leafId: string | null;
}

export interface SessionTreePayload extends SessionTree {
	/** The file the tree describes; absent for a session pi has not written yet. */
	sessionPath?: string;
}

/**
 * Entry types that describe the session rather than the conversation: pi's tree
 * hides them in its default view and this one has no action for them either.
 * `custom_message` is not in the list — extensions inject those into the context.
 */
const HIDDEN_TYPES = new Set([
	"label",
	"usage",
	"context_edit",
	"custom",
	"model_change",
	"thinking_level_change",
	"session_info",
]);

/** Long enough to recognise a message, short enough for one line. */
const PREVIEW_MAX = 160;
const STEP_PREVIEW_MAX = 140;
/** A single turn can call hundreds of tools; the badge carries the real count. */
const MAX_STEPS_PER_ROW = 200;

/**
 * Parses one JSONL line into a tree entry.
 *
 * A partially written trailing line is normal while pi is running, so unparsable
 * lines are skipped instead of failing the read; entries without an id cannot be
 * linked into the tree and are dropped too.
 */
export function parseSessionTreeEntry(line: string): SessionTreeEntry | undefined {
	if (!line.trim()) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== "object") return undefined;
	const entry = parsed as Record<string, unknown>;
	// The header names the file, not a conversation entry; `get_entries` drops it too.
	if (entry.type === "session") return undefined;
	if (typeof entry.id !== "string" || !entry.id || typeof entry.type !== "string") return undefined;
	return entry as unknown as SessionTreeEntry;
}

/** Parses a whole session file's content into tree entries. */
export function parseSessionTreeEntries(content: string): SessionTreeEntry[] {
	const entries: SessionTreeEntry[] = [];
	for (const line of content.split("\n")) {
		const entry = parseSessionTreeEntry(line);
		if (entry) entries.push(entry);
	}
	return entries;
}

/** The leaf a session file ends on: entries are appended, so the last one is current. */
export function leafOfEntries(entries: readonly SessionTreeEntry[]): string | null {
	return entries.at(-1)?.id ?? null;
}

/** Collapses a message into one bounded line. */
export function collapsePreview(text: string, max = PREVIEW_MAX): string {
	const clean = text.replace(/\s+/g, " ").trim();
	return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function roleOf(entry: SessionTreeEntry): string {
	return entry.type === "message" && typeof entry.message?.role === "string" ? entry.message.role : "";
}

/** Tool results are activity inside a turn, not turns of their own. */
function isStep(entry: SessionTreeEntry): boolean {
	const role = roleOf(entry);
	return role === "toolResult" || role === "bashExecution";
}

/** A turn that failed or was aborted keeps its row even without text. */
function isFailedTurn(entry: SessionTreeEntry): boolean {
	const stopReason = entry.message?.stopReason;
	const stopped = typeof stopReason === "string" && stopReason !== "stop" && stopReason !== "toolUse";
	return stopped || Boolean(entry.message?.errorMessage);
}

/**
 * Whether an entry earns a row.
 *
 * pi's tree drops assistant turns that only called tools unless they are the
 * current position; the desktop follows it, so a tool-heavy run does not grow a
 * row per round. The leaf keeps its row so "where am I" stays answerable.
 */
function isVisible(entry: SessionTreeEntry, leafId: string | null): boolean {
	if (HIDDEN_TYPES.has(entry.type) || isStep(entry)) return false;
	if (entry.type !== "message") return true;
	const role = roleOf(entry);
	// System entries carry the prompt and tool declarations, not the conversation.
	if (role === "system") return false;
	const text = textOfContent(entry.message?.content, " ").trim();
	return !(role === "assistant" && entry.id !== leafId && !text && !isFailedTurn(entry));
}

function toolCallsById(entries: readonly SessionTreeEntry[]): Map<string, { name: string; argument?: string }> {
	const calls = new Map<string, { name: string; argument?: string }>();
	for (const entry of entries) {
		if (roleOf(entry) !== "assistant" || !Array.isArray(entry.message?.content)) continue;
		for (const block of entry.message.content) {
			if (!block || typeof block !== "object") continue;
			const call = block as { type?: string; id?: unknown; name?: unknown; arguments?: unknown };
			if (call.type !== "toolCall" || typeof call.id !== "string") continue;
			calls.set(call.id, {
				name: typeof call.name === "string" ? call.name : "tool",
				argument: firstArgument(call.arguments),
			});
		}
	}
	return calls;
}

/** The first string argument of a tool call, which is the one that names its target. */
function firstArgument(args: unknown): string | undefined {
	if (!args || typeof args !== "object") return undefined;
	for (const value of Object.values(args as Record<string, unknown>)) {
		if (typeof value === "string" && value.trim()) return value;
	}
	return undefined;
}

function assistantPreview(entry: SessionTreeEntry): string {
	const text = textOfContent(entry.message?.content, " ").trim();
	if (text) return text;
	return typeof entry.message?.errorMessage === "string" ? entry.message.errorMessage : "";
}

function stepOf(entry: SessionTreeEntry, calls: Map<string, { name: string; argument?: string }>): SessionTreeStep {
	if (roleOf(entry) === "bashExecution") {
		const command = typeof entry.message?.command === "string" ? entry.message.command : "";
		return { id: entry.id, kind: "bash", preview: collapsePreview(command, STEP_PREVIEW_MAX) };
	}
	const callId = entry.message?.toolCallId;
	const match = typeof callId === "string" ? calls.get(callId) : undefined;
	const name = match?.name ?? (typeof entry.message?.toolName === "string" ? entry.message.toolName : undefined);
	return {
		id: entry.id,
		kind: "tool",
		...(name ? { name } : {}),
		// The arguments say what the call did; the result text only repeats it.
		preview: collapsePreview(match?.argument ?? textOfContent(entry.message?.content, " "), STEP_PREVIEW_MAX),
	};
}

function rowOf(
	entry: SessionTreeEntry,
	lane: number,
	children: number,
	active: boolean,
	label: string | undefined,
	steps: { items: SessionTreeStep[]; total: number } | undefined,
): SessionTreeRow {
	let kind: SessionTreeKind = "assistant";
	let detail: string | undefined;
	let preview = "";

	switch (entry.type) {
		case "message":
			if (roleOf(entry) === "user") {
				kind = "user";
				preview = textOfContent(entry.message?.content, " ");
			} else {
				kind = "assistant";
				preview = assistantPreview(entry);
			}
			break;
		case "custom_message":
			kind = "custom";
			detail = typeof entry.customType === "string" ? entry.customType : undefined;
			preview = textOfContent(entry.content, " ");
			break;
		case "compaction":
			kind = "compaction";
			preview = typeof entry.summary === "string" ? entry.summary : "";
			break;
		case "branch_summary":
			kind = "branch";
			preview = typeof entry.summary === "string" ? entry.summary : "";
			break;
		default:
			break;
	}

	return {
		id: entry.id,
		lane,
		// Filled in once the row order is known: a lane is one contiguous run.
		laneTop: true,
		laneBottom: true,
		kind,
		...(detail ? { detail } : {}),
		preview: collapsePreview(preview),
		...(typeof entry.message?.timestamp === "number" ? { messageTimestamp: entry.message.timestamp } : {}),
		...(typeof entry.timestamp === "string" ? { timestamp: entry.timestamp } : {}),
		...(label ? { label } : {}),
		active,
		forkable: kind === "user" && entry.forkable !== false,
		children,
		steps: steps?.items ?? [],
		stepsTotal: steps?.total ?? 0,
	};
}

/**
 * Flattens the session tree into drawable rows, depth first.
 *
 * Hidden entries are spliced out rather than left as gaps: their children are
 * re-parented to the nearest visible ancestor, exactly like pi re-chains labels
 * when it copies a branch. Rows follow file order (oldest first), so a branch
 * reads as the conversation went and the active path is a contiguous run.
 *
 * Only a fork moves a row off the trunk. A linear chain — which is nearly every
 * session — stays in lane 0, so the outline reads top to bottom instead of
 * stepping right once per tool call. The second and later children of a node
 * open a new lane; it is the compact form of a tree with little to draw.
 */
export function buildSessionTree(entries: readonly SessionTreeEntry[], leafId: string | null): SessionTree {
	const byId = new Map<string, SessionTreeEntry>();
	for (const entry of entries) {
		if (typeof entry.id === "string" && entry.id && !byId.has(entry.id)) byId.set(entry.id, entry);
	}

	// Labels are entries of their own; the newest one on a target wins, and an
	// entry without `label` clears it again.
	const labels = new Map<string, string>();
	for (const entry of entries) {
		if (entry.type !== "label" || typeof entry.targetId !== "string") continue;
		if (typeof entry.label === "string" && entry.label.trim()) labels.set(entry.targetId, entry.label.trim());
		else labels.delete(entry.targetId);
	}

	const visibleIds = new Set<string>();
	for (const entry of entries) {
		if (isVisible(entry, leafId)) visibleIds.add(entry.id);
	}

	const parentCache = new Map<string, string | null>();
	const visibleParent = (entry: SessionTreeEntry): string | null => {
		const cached = parentCache.get(entry.id);
		if (cached !== undefined) return cached;
		const visited: string[] = [entry.id];
		const seen = new Set<string>(visited);
		let parent = typeof entry.parentId === "string" ? entry.parentId : null;
		let resolved: string | null = null;
		while (parent) {
			if (seen.has(parent)) {
				resolved = null;
				break;
			}
			const memoized = parentCache.get(parent);
			if (memoized !== undefined) {
				resolved = visibleIds.has(parent) ? parent : memoized;
				break;
			}
			if (visibleIds.has(parent)) {
				resolved = parent;
				break;
			}
			const parentEntry = byId.get(parent);
			if (!parentEntry) {
				resolved = null;
				break;
			}
			seen.add(parent);
			visited.push(parent);
			parent = typeof parentEntry.parentId === "string" ? parentEntry.parentId : null;
		}
		for (const id of visited) parentCache.set(id, resolved);
		return resolved;
	};

	const childrenOf = new Map<string | null, SessionTreeEntry[]>();
	for (const entry of entries) {
		if (!visibleIds.has(entry.id)) continue;
		const parent = visibleParent(entry);
		const siblings = childrenOf.get(parent);
		if (siblings) siblings.push(entry);
		else childrenOf.set(parent, [entry]);
	}

	// A step whose own ancestors are all steps or hidden entries (a command run
	// before the first prompt) belongs to the turn it fed into instead.
	const nextVisible = new Map<string, string>();
	let upcoming: string | undefined;
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index]!;
		if (visibleIds.has(entry.id)) {
			upcoming = entry.id;
			continue;
		}
		if (isStep(entry) && upcoming) nextVisible.set(entry.id, upcoming);
	}

	const calls = toolCallsById(entries);
	const stepsByOwner = new Map<string, { items: SessionTreeStep[]; total: number }>();
	for (const entry of entries) {
		if (!isStep(entry)) continue;
		const owner = visibleParent(entry) ?? nextVisible.get(entry.id);
		if (!owner) continue;
		const bucket = stepsByOwner.get(owner) ?? { items: [], total: 0 };
		bucket.total += 1;
		if (bucket.items.length < MAX_STEPS_PER_ROW) bucket.items.push(stepOf(entry, calls));
		stepsByOwner.set(owner, bucket);
	}

	const activeIds = new Set<string>();
	let cursor = leafId;
	let guard = 0;
	while (cursor && guard++ <= byId.size) {
		const entry = byId.get(cursor);
		if (!entry) break;
		if (visibleIds.has(entry.id)) activeIds.add(entry.id);
		cursor = typeof entry.parentId === "string" ? entry.parentId : null;
	}

	// The leaf itself may be hidden (a tool result, a label or usage entry sits
	// last); the mark then belongs to the nearest visible ancestor.
	let current: string | null = leafId;
	guard = 0;
	while (current && guard++ <= byId.size) {
		const entry = byId.get(current);
		if (!entry) break;
		if (isVisible(entry, leafId)) break;
		current = typeof entry.parentId === "string" ? entry.parentId : null;
	}

	const rows: SessionTreeRow[] = [];
	const roots = childrenOf.get(null) ?? [];
	const stack = [...roots].reverse().map((entry, index) => ({ entry, lane: roots.length - 1 - index }));
	let nextLane = roots.length;
	while (stack.length > 0) {
		const { entry, lane } = stack.pop()!;
		const children = childrenOf.get(entry.id) ?? [];
		rows.push(
			rowOf(entry, lane, children.length, activeIds.has(entry.id), labels.get(entry.id), stepsByOwner.get(entry.id)),
		);
		// The first child continues the trunk; each later one is a fork with its own lane.
		const lanes = children.map((_, index) => (index === 0 ? lane : nextLane++));
		for (let index = children.length - 1; index >= 0; index -= 1) {
			stack.push({ entry: children[index]!, lane: lanes[index]! });
		}
	}

	// A lane is drawn as one contiguous run: the first row of a run trims the rail
	// above the node and the last trims it below, so an abandoned branch ends where
	// it ended instead of running on into the next lane.
	for (let index = 0; index < rows.length; index += 1) {
		const row = rows[index]!;
		row.laneTop = index > 0 && rows[index - 1]!.lane === row.lane;
		row.laneBottom = index + 1 < rows.length && rows[index + 1]!.lane === row.lane;
	}

	return { rows, leafId: current && byId.has(current) ? current : null };
}
