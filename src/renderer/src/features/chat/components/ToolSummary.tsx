import { memo, useEffect, useState } from "react";

import { useT } from "../../../i18n";
import { Icon } from "../../../shared/ui";

interface SummaryProps {
	count: number;
	title: string;
	running: number;
	failed: number;
	pending: boolean;
	input?: string;
	thoughts?: number;
}

function formatDuration(t: ReturnType<typeof useT>, durationMs: number) {
	if (durationMs < 1000) return t("tool.underSecond");
	const total = Math.floor(durationMs / 1000);
	const seconds = total % 60;
	const minutes = Math.floor(total / 60) % 60;
	const hours = Math.floor(total / 3600);
	if (hours) return t("tool.elapsedHours", { hours, minutes, seconds });
	if (minutes) return t("tool.elapsedMinutes", { minutes, seconds });
	return t("tool.elapsedSeconds", { seconds });
}

// Completed rows use the same counts on replay, even when a kernel supplies extra timing fields.
function thoughtCount(t: ReturnType<typeof useT>, count: number) {
	return t(count === 1 ? "tool.oneThought" : "tool.thoughtCount", { count });
}

export function ToolSummary({ count, title, running, failed, pending, input, thoughts = 0 }: SummaryProps) {
	const t = useT();
	const calls = t(count === 1 ? "tool.singleCall" : "tool.groupCount", { count });
	const mixed = thoughts > 0 && !running && !pending;
	let text = running ? input : pending ? calls : t(count === 1 ? "tool.ranOne" : "tool.ranMany", { count });
	if (mixed) {
		text = t(count === 1 ? "tool.mixedOne" : "tool.mixedMany", { thought: thoughtCount(t, thoughts), count });
	}
	const label = [
		calls,
		title,
		running && t("tool.groupRunning", { count: running }),
		failed && t("tool.groupFailed", { count: failed }),
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<>
			<span className="tool-count" data-running={running > 0 || undefined} role="img" title={label} aria-label={label}>
				<Icon size={14}>
					{mixed ? (
						<path d="M3 5h17M3 11h10M3 17h5m4-.6 3.1 3.1L22 12" />
					) : (
						<path d="M21 6.5a6 6 0 0 1-7.8 7.7l-6.5 6.5a2.4 2.4 0 0 1-3.4-3.4l6.5-6.5A6 6 0 0 1 17.5 3l-4 4 3.5 3.5Z" />
					)}
				</Icon>
			</span>
			<span className="tool-summary" title={text}>
				{text}
			</span>
		</>
	);
}

/** Only the current thought owns a clock. Token updates leave it alone. */
export const ThinkingSummary = memo(function ThinkingSummary({
	active,
	startedAt,
	count,
}: {
	active: boolean;
	startedAt?: number;
	count: number;
}) {
	const t = useT();
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (startedAt === undefined) return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [startedAt]);
	const elapsed = startedAt === undefined ? undefined : Math.max(0, now - startedAt);
	const label =
		elapsed !== undefined
			? t(elapsed < 1000 ? "tool.thinkingBrief" : "tool.thinking", { duration: formatDuration(t, elapsed) })
			: active
				? t("message.thinking")
				: thoughtCount(t, count);
	return (
		<>
			<span className="tool-count" data-running={active || undefined} aria-hidden="true">
				<Icon size={14}>
					<path d="M12 5a3 3 0 0 0-6 0v1a4 4 0 0 0-2.5 6.5A4.5 4.5 0 0 0 6 19a3.2 3.2 0 0 0 6-1.5V5Zm0 0a3 3 0 0 1 6 0v1a4 4 0 0 1 2.5 6.5A4.5 4.5 0 0 1 18 19a3.2 3.2 0 0 1-6-1.5" />
					<path d="M6 6q0 2 2 2m10-2q0 2-2 2M12 10q0 3-3 3m3-3q0 3 3 3M6 19q0-2 2-2m10 2q0-2-2-2" />
				</Icon>
			</span>
			<span className="tool-summary" title={label}>
				{label}
			</span>
		</>
	);
});
