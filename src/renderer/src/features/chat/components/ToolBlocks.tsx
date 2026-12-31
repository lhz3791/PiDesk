import { createContext, memo, useContext, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { DisclosureIcon } from "../../../shared/ui";
import { usePiStore } from "../../../app/store";
import { progressSelector, toolArgs, toolProgress, toolTitle, type Runs, type ToolCall } from "../lib/tool-groups";
import type { Activity } from "../lib/activity";
import { useStickyDisclosure } from "../lib/use-sticky-disclosure";
import type { ToolRun } from "../lib/transcript";
import { headlineArgument, Thinking, ToolChip } from "./Markdown";
import { ThinkingSummary, ToolSummary } from "./ToolSummary";
import { useToolDisclosure } from "./ToolDisclosures";

/** A preview or a split pane supplies its own runs instead of the active session's. */
export const TranscriptToolsContext = createContext<Runs | null>(null);

type RowMode = "compact" | "detail" | "latest";

function renderToolChip(call: ToolCall, run: ToolRun | undefined, mode: RowMode) {
	return (
		<ToolChip
			callId={call.id}
			name={call.name || "tool"}
			args={toolArgs(call, run)}
			status={run?.status ?? "pending"}
			displayKey={run?.displayKey}
			output={run?.output ?? ""}
			images={run?.images}
			details={run?.details}
			compact={mode === "compact"}
			latest={mode === "latest"}
		/>
	);
}

const LiveTool = memo(function LiveTool({ call, mode }: { call: ToolCall; mode: RowMode }) {
	const run = usePiStore((state) => state.tools[call.id]);
	return renderToolChip(call, run, mode);
});

interface GroupProps {
	activity?: Activity;
	calls: ToolCall[];
	latestId?: string;
	tools?: Runs | null;
}

function toolRow(call: ToolCall, index: number, tools: Runs | null, mode: RowMode = "compact") {
	return tools ? (
		<ToolRow key={call.id || index} call={call} run={tools[call.id]} mode={mode} />
	) : (
		<LiveTool key={call.id || index} call={call} mode={mode} />
	);
}

const ToolRow = memo(function ToolRow({ call, run, mode }: { call: ToolCall; run?: ToolRun; mode: RowMode }) {
	return renderToolChip(call, run, mode);
});

type Progress = ReturnType<typeof toolProgress>;

function ToolGroup({ activity, calls, latestId, tools = null, progress }: GroupProps & { progress: Progress }) {
	const entries = activity?.entries ?? calls;
	const first = entries[0];
	const [open, setOpen] = useToolDisclosure(first && "thought" in first ? first.key : calls[0]?.id, true);
	const { chipRef, sticky, stuck, prepareToggle } = useStickyDisclosure(open);
	const active = activity?.activeThought;
	const thinking = active !== undefined || calls.length === 0;
	const { running, failed, current, args } = progress;
	const thoughts = entries.length - calls.length;
	const title = useMemo(() => toolTitle(calls), [calls]);
	const input = useMemo(() => args && headlineArgument(args)?.value, [args]);
	const summary = input || current?.name;
	const status = active !== undefined ? "thinking" : failed ? "error" : running ? "running" : "success";
	return (
		<div ref={chipRef} className="tool-chip tool-group" data-status={status}>
			<button
				type="button"
				className="tool-chip-header"
				aria-expanded={open}
				data-sticky={sticky ? "true" : undefined}
				data-stuck={stuck ? "true" : undefined}
				onClick={() => {
					prepareToggle(!open);
					setOpen(!open);
				}}
			>
				{thinking ? (
					<ThinkingSummary
						key={active?.key ?? "past"}
						active={active !== undefined}
						startedAt={active?.startedAt}
						count={thoughts}
					/>
				) : (
					<ToolSummary
						count={calls.length}
						thoughts={thoughts}
						title={title}
						input={summary}
						running={running}
						failed={failed}
						pending={progress.pending}
					/>
				)}
				{open ? <DisclosureIcon expanded size={12} /> : null}
			</button>
			{open ? (
				<div className="tool-group-items">
					{entries.map((entry, index) => {
						if ("thought" in entry) {
							if (entries.length === 1)
								return (
									<div key={entry.key} className="thinking-body">
										{entry.thought}
									</div>
								);
							return <Thinking key={entry.key} text={entry.thought} active={entry === active} />;
						}
						return toolRow(entry, index, tools, latestId && entry.id === latestId ? "latest" : "detail");
					})}
				</div>
			) : null}
		</div>
	);
}

function LiveGroup({ calls, latestId, activity }: GroupProps) {
	const select = useMemo(() => progressSelector(calls), [calls]);
	const progress = usePiStore(useShallow(select));
	return <ToolGroup activity={activity} calls={calls} latestId={latestId} progress={progress} />;
}

export const ToolBlocks = memo(function ToolBlocks({ calls, activity, latestId, tools }: GroupProps) {
	const context = useContext(TranscriptToolsContext);
	const runs = tools ?? context;
	if (!calls.length && !activity?.entries.length) return null;
	if (calls.length === 1 && (!activity || activity.entries.length === 1)) return toolRow(calls[0]!, 0, runs);
	return runs ? (
		<ToolGroup
			activity={activity}
			calls={calls}
			latestId={latestId}
			tools={runs}
			progress={toolProgress(calls, runs)}
		/>
	) : (
		<LiveGroup activity={activity} calls={calls} latestId={latestId} />
	);
});
