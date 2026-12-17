import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Root of pi's per-user data: sessions, trust and MCP config live under it, and
 * `PI_AGENT_DIR` relocates it (the tests use that to run against a scratch dir).
 *
 * It lives in `platform/` because four features need the same answer; importing
 * the runtime's public surface for it made `sessions` depend on the controller
 * that reads session files back.
 */
export function piAgentDir(): string {
	return process.env.PI_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}
