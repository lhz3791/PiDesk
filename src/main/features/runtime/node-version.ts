import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

// Pi may require a newer Node than the desktop helper. Only interpret a simple
// minimum here. Leave complex engine ranges to npm and custom launchers.
export function nodeTooOld(version: string, engine?: unknown): boolean {
	const current = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
	if (!current) return false;
	const minimum = typeof engine === "string" && /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(engine.trim());
	const required = minimum ? minimum.slice(1).map(Number) : [22, 12, 0];
	for (const [index, part] of required.entries()) {
		const actual = Number(current[index + 1]);
		if (actual !== part) return actual < part;
	}
	return false;
}

export async function piNodeTooOld(engine?: unknown): Promise<boolean> {
	const override = process.env.PIDESK_NODE;
	if (!override || override === process.execPath) return nodeTooOld(process.versions.node, engine);
	try {
		// A configured Pi runtime can differ from the Node that runs this helper.
		const { stdout } = await exec(override, ["--version"], { timeout: 3000, windowsHide: true });
		return nodeTooOld(stdout, engine);
	} catch {
		// An opaque launcher is not evidence of an outdated Node.
		return false;
	}
}
