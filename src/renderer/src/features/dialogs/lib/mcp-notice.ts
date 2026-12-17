/**
 * pi's MCP report, read as state instead of a message.
 *
 * A session start probes every enabled MCP server and announces the ones that are
 * not usable in a single `ui.notify`:
 *
 *     MCP servers need attention:
 *       unreal: failed: fetch failed
 *     Run /mcp to fix.
 *
 * Whether a server is reachable depends on the machine or the tunnel behind it, not
 * on anything the user just did, and a toast on every launch says nothing they can
 * act on. The desktop keeps these as per-server state — the MCP panel greys the row
 * out and the reason lives in its tooltip — so only lines that describe no server
 * (a broken `mcp.json`, say) still surface as a notice.
 */
export interface McpServerProblem {
	server: string;
	/** pi's wording, e.g. "failed: fetch failed" or "needs sign-in". */
	detail: string;
}

export interface McpReport {
	problems: McpServerProblem[];
	/** Lines the report could not attribute to one server's connection state. */
	notes: string[];
}

const HEADER = "MCP servers need attention:";
const FOOTER = "Run /mcp to fix.";
/**
 * The states pi can print for one server. An unknown line stays a note: graying a
 * row has to mean "pi said this server is unusable", never "we could not read it".
 */
const SERVER_STATE = /^(failed:|needs sign-in\b)|only reachable from codemode/;

export function parseMcpReport(message: string): McpReport | undefined {
	const lines = message.split(/\r?\n/);
	if (lines[0]?.trim() !== HEADER) return undefined;
	const problems: McpServerProblem[] = [];
	const notes: string[] = [];
	for (const raw of lines.slice(1)) {
		const line = raw.trim();
		if (!line || line === FOOTER) continue;
		const separator = line.indexOf(": ");
		if (separator > 0) {
			const server = line.slice(0, separator);
			const detail = line.slice(separator + 2).trim();
			if (SERVER_STATE.test(detail)) {
				problems.push({ server, detail });
				continue;
			}
		}
		notes.push(line);
	}
	return { problems, notes };
}
