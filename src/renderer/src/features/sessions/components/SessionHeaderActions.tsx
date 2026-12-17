/**
 * The session header's right-hand controls.
 *
 * They belong to the active session, so split view renders the same component in
 * the selected pane's header once the global topbar leaves to save height.
 */
import { usePiStore } from "../../../app/store";
import { StatusPill } from "../../status";
import { SessionHistoryControl } from "./SessionHistoryControl";
import { SessionInsightsControl } from "./SessionInsightsControl";

export function SessionHeaderActions({
	showStatus = true,
	beforeAction,
	ready,
	contextKnown = true,
}: {
	/** The selected pane already names its own state, so only the topbar shows the pill. */
	showStatus?: boolean;
	/**
	 * A background pane has no active process yet. Actions wait for it to become the
	 * active column; a failed focus must not run the action on the wrong session.
	 */
	beforeAction?: () => Promise<boolean>;
	/** Override the global readiness for a pane whose process is starting or dead. */
	ready?: boolean;
	/** A background pane has no per-session stats; hide the active session's numbers. */
	contextKnown?: boolean;
}) {
	const storeStatus = usePiStore((state) => state.status);
	const compact = usePiStore((state) => state.compact);
	// Primitives, not `stats.contextUsage`: the gauge sits in the header, and the object
	// changes identity on every stats refresh, which would re-render every subscriber.
	const storeTokens = usePiStore((state) => state.stats?.contextUsage?.tokens ?? null);
	const storeWindow = usePiStore((state) => state.stats?.contextUsage?.contextWindow ?? null);
	const storePercent = usePiStore((state) => state.stats?.contextUsage?.percent ?? null);
	const contextTokens = contextKnown ? storeTokens : null;
	const contextWindow = contextKnown ? storeWindow : null;
	const contextPercent = contextKnown ? storePercent : null;
	const enabled = ready ?? storeStatus === "ready";

	return (
		<div className="topbar-actions">
			{showStatus ? <StatusPill /> : null}
			{/* Two glyphs for the session's two readings: the ring for what the window
			    holds and costs, the outline for what it contains. A background pane
			    focuses itself before either card reads its data. */}
			<SessionInsightsControl
				contextTokens={contextTokens}
				contextWindow={contextWindow}
				contextPercent={contextPercent}
				enabled={enabled}
				onCompact={() => void compact()}
				beforeAction={beforeAction}
			/>
			<SessionHistoryControl beforeAction={beforeAction} />
		</div>
	);
}
