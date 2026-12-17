import { createContext, memo, useContext } from "react";

import type { ToolCallContent } from "@shared/protocol/types";

import { usePiStore } from "../../../app/store";
import type { ToolRun } from "../lib/transcript";
import { ToolChip } from "./Markdown";

/** A preview or a split pane supplies its own runs instead of the active session's. */
export const TranscriptToolsContext = createContext<Record<string, ToolRun> | null>(null);

function renderToolChip(call: ToolCallContent, run: ToolRun | undefined, latest: boolean) {
	return (
		<ToolChip
			name={call.name}
			args={run?.args && Object.keys(run.args).length > 0 ? run.args : call.arguments}
			status={run?.status ?? "running"}
			displayKey={run?.displayKey}
			output={run?.output ?? ""}
			images={run?.images}
			details={run?.details}
			durationMs={run?.durationMs}
			latest={latest}
		/>
	);
}

/** Active-session tool row: subscribes only to its own entry in `state.tools`. */
const LiveToolBlock = memo(function LiveToolBlock({ call, latest }: { call: ToolCallContent; latest: boolean }) {
	const run = usePiStore((state) => state.tools[call.id]);
	return renderToolChip(call, run, latest);
});

/** Preview / split-pane tool row: reads from supplied context with zero store subscription. */
const PreviewToolBlock = memo(function PreviewToolBlock({
	call,
	run,
	latest,
}: {
	call: ToolCallContent;
	run: ToolRun | undefined;
	latest: boolean;
}) {
	return renderToolChip(call, run, latest);
});

const EMPTY_ARGS: Record<string, unknown> = {};

function renderStreamingToolChip(name: string, run: ToolRun | undefined, latest: boolean) {
	return (
		<ToolChip
			name={name || "tool"}
			args={run?.args ?? EMPTY_ARGS}
			status={run?.status ?? "running"}
			displayKey={run?.displayKey}
			output={run?.output ?? ""}
			images={run?.images}
			details={run?.details}
			durationMs={run?.durationMs}
			latest={latest}
		/>
	);
}

/** Active-session streaming tool chip: subscribes only to its own entry in `state.tools`. */
export const LiveStreamingToolChip = memo(function LiveStreamingToolChip({
	id,
	name,
	latest,
}: {
	id: string;
	name: string;
	latest: boolean;
}) {
	const run = usePiStore((state) => (id ? state.tools[id] : undefined));
	return renderStreamingToolChip(name, run, latest);
});

/** Split-pane streaming tool chip: reads supplied runs with zero store subscription. */
export const PreviewStreamingToolChip = memo(function PreviewStreamingToolChip({
	name,
	run,
	latest,
}: {
	name: string;
	run: ToolRun | undefined;
	latest: boolean;
}) {
	return renderStreamingToolChip(name, run, latest);
});

export const ToolBlocks = memo(function ToolBlocks({
	calls,
	latestId,
}: {
	calls: ToolCallContent[];
	latestId?: string;
}) {
	const preview = useContext(TranscriptToolsContext);
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
			{calls.map((call) =>
				preview ? (
					<PreviewToolBlock key={call.id} call={call} run={preview[call.id]} latest={call.id === latestId} />
				) : (
					<LiveToolBlock key={call.id} call={call} latest={call.id === latestId} />
				),
			)}
		</div>
	);
});
