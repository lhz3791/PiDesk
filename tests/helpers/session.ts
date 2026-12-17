import type { SessionState } from "../../src/shared/protocol/types";

/**
 * The shape every store test starts from.
 *
 * Nine suites build a `SessionState` for a fake file; keeping one
 * implementation means a field added to pi's `get_state` is a single edit here
 * instead of nine copies that drift.
 */
export function sessionState(sessionFile: string | undefined, overrides: Partial<SessionState> = {}): SessionState {
	return {
		sessionId: sessionFile ?? "fresh",
		...(sessionFile ? { sessionFile } : {}),
		thinkingLevel: "off",
		isStreaming: false,
		isCompacting: false,
		autoCompactionEnabled: true,
		messageCount: 0,
		pendingMessageCount: 0,
		...overrides,
	};
}
