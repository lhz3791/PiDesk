/**
 * The session header's right-hand controls.
 *
 * They belong to the active session, so split view renders the same component in
 * the selected pane's header once the global topbar leaves to save height.
 */
import { readOnlySession } from "../../../app/session-harness";
import { useT } from "../../../i18n";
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
	const t = useT();
	const locked = usePiStore((state) => !panePath && !!readOnlySession(state));
	const storeStatus = usePiStore((state) => state.status);
	const compact = usePiStore((state) => state.compact);
	const context = usePiStore((state) =>
		locked
			? undefined
			: (panePath ? state.extraPanes.find((pane) => pane.path === panePath)?.view.stats : state.stats)?.contextUsage,
	);
	const compacting = usePiStore((state) =>
		Boolean(
			(panePath ? state.extraPanes.find((pane) => pane.path === panePath)?.view.session : state.session)?.isCompacting,
		),
	);
	const enabled = ready ?? storeStatus === "ready";

	return (
		<div className="topbar-actions" key={locked ? "locked" : "live"}>
			{showStatus ? (
				locked ? (
					<span className="pill">
						<span className="dot" />
						{t("preview.readOnly")}
					</span>
				) : (
					<StatusPill />
				)
			) : null}
			{/* Two glyphs for the session's two readings: the ring for what the window
			    holds and costs, the outline for what it contains. A background pane
			    focuses itself before either card reads its data. */}
			<SessionInsightsControl
				disabled={locked}
				contextTokens={context?.tokens ?? null}
				contextWindow={context?.contextWindow ?? null}
				contextPercent={context?.percent ?? null}
				enabled={enabled}
				compacting={!locked && compacting}
				onCompact={() => void compact()}
				beforeAction={beforeAction}
			/>
			<SessionHistoryControl disabled={locked} beforeAction={beforeAction} />
		</div>
	);
}
