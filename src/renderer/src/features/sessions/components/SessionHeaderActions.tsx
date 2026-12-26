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
	panePath,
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
	panePath?: string;
}) {
	const storeStatus = usePiStore((state) => state.status);
	const compact = usePiStore((state) => state.compact);
	const context = usePiStore(
		(state) =>
			(panePath ? state.extraPanes.find((pane) => pane.path === panePath)?.view.stats : state.stats)?.contextUsage,
	);
	const enabled = ready ?? storeStatus === "ready";

	return (
		<div className="topbar-actions">
			{showStatus ? <StatusPill /> : null}
			{/* Two glyphs for the session's two readings: the ring for what the window
			    holds and costs, the outline for what it contains. A background pane
			    focuses itself before either card reads its data. */}
			<SessionInsightsControl
				contextTokens={context?.tokens ?? null}
				contextWindow={context?.contextWindow ?? null}
				contextPercent={context?.percent ?? null}
				enabled={enabled}
				onCompact={() => void compact()}
				beforeAction={beforeAction}
			/>
			<SessionHistoryControl beforeAction={beforeAction} />
		</div>
	);
}
