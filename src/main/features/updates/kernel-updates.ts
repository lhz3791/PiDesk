import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { KernelId, KernelUpdate, PiRuntimeInfo } from "@shared/protocol/types";
import { kernelConfigDir } from "../../platform/kernel-config";
import { resolvePiRuntime } from "../runtime";
import { compareVersions, fetchBytes } from "./app-update";
import { addUserCli, detectPlan, runInstaller } from "./kernel-install";

const exec = promisify(execFile);

const feeds = {
	pi: "https://pi.dev/api/latest-version",
	opencode: "https://registry.npmjs.org/@opencode%2fcli/latest",
	codex: "https://registry.npmjs.org/@openai%2fcodex/latest",
};
interface Probe {
	path?: string;
	version?: string;
}
export interface KernelInputs {
	cwd: string;
	codex: Probe;
	opencode: Probe;
	grok?: Probe;
}
async function release(id: KernelId, cliPath?: string) {
	if (id === "grok") {
		if (!cliPath) throw new Error("Grok CLI missing");
		const { stdout } = await exec(cliPath, ["update", "--check", "--json"], {
			timeout: 15_000,
			windowsHide: true,
			maxBuffer: 1024 * 1024,
		});
		const data = JSON.parse(stdout) as {
			latestVersion?: unknown;
			currentVersion?: unknown;
			updateAvailable?: unknown;
		};
		const version = data.latestVersion ?? (data.updateAvailable === false ? data.currentVersion : undefined);
		if (typeof version !== "string" || !/^v?\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) {
			throw new Error("Invalid kernel version");
		}
		return version.replace(/^v/, "");
	}
	if (id === "pi" && process.env.PI_OFFLINE) throw new Error("Offline");
	const bytes = await fetchBytes(feeds[id], 15_000, 2 * 1024 * 1024);
	const data = JSON.parse(Buffer.from(bytes).toString("utf8"));
	const version = data.version;
	if (typeof version !== "string" || !/^v?\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid kernel version");
	return version.replace(/^v/, "");
}

async function local(inputs: KernelInputs, id: KernelId) {
	let runtime: PiRuntimeInfo | undefined;
	let probe: Probe;
	if (id === "pi") {
		runtime = await resolvePiRuntime(inputs.cwd, undefined, "manifest").catch(() => undefined);
		probe = { path: runtime?.cliPath, version: runtime?.version };
	} else probe = inputs[id] ?? {};
	const { path, version } = probe;
	const current = version?.match(/(?:^|\s)v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\s|$)/)?.[1];
	const plan = path && !runtime?.nodeTooOld ? await detectPlan(id, path, runtime) : undefined;
	const row: KernelUpdate = {
		id,
		path,
		configDir: path ? kernelConfigDir(id) : undefined,
		current,
		method: plan?.method ?? "external",
		automatic: plan?.automatic ?? false,
		status: path ? "unknown" : "missing",
	};
	return { plan, row, runtime };
}

export async function checkKernels(inputs: KernelInputs) {
	return Promise.all(
		(["pi", "opencode", "codex", "grok"] as const).map(async (id) => {
			const { row } = await local(inputs, id);
			if (!row.path) return row;
			try {
				const latest = await release(id, row.path);
				row.latest = latest;
				if (row.current) row.status = compareVersions(latest, row.current) > 0 ? "available" : "current";
			} catch {
				row.status = "failed";
			}
			return row;
		}),
	);
}

export async function addKernel(inputs: KernelInputs, id: KernelId) {
	const { row, runtime } = await local(inputs, id);
	if (runtime?.nodeTooOld) return { reason: "node" };
	if (row.path || (id === "pi" && process.env.PIDESK_CLI)) return { reason: "conflict" };
	const reason = await addUserCli(id);
	return reason ? { reason } : {};
}

export async function verifyAddition(inputs: KernelInputs, id: KernelId) {
	const { row, runtime } = await local(inputs, id);
	if (runtime?.nodeTooOld) return { reason: "node" };
	const expectedMethod = id === "grok" ? "grok" : "npm";
	if (!row.path || !row.current || row.method !== expectedMethod) return { reason: "verify" };
	if (id === "pi") {
		const probed = await resolvePiRuntime(inputs.cwd);
		if (probed.nodeTooOld) return { reason: "node" };
		if (probed.version !== row.current) return { reason: "verify" };
	}
	return { kernel: { ...row, latest: row.current, status: "current" }, runtime };
}

export async function installKernel(inputs: KernelInputs, expected: KernelUpdate, automatic: boolean) {
	const { plan, row } = await local(inputs, expected.id);
	if (
		!plan ||
		!expected.latest ||
		!row.current ||
		row.current !== expected.current ||
		row.path !== expected.path ||
		row.method !== expected.method ||
		(automatic && !row.automatic) ||
		compareVersions(expected.latest, row.current) <= 0
	)
		throw new Error("Installation changed");
	await runInstaller(plan, expected.latest);
}

export async function verifyKernel(inputs: KernelInputs, expected: KernelUpdate) {
	const { row, runtime } = await local(inputs, expected.id);
	if (!row.current || !expected.latest || compareVersions(row.current, expected.latest) < 0)
		throw new Error("Installed version did not advance");
	return { kernel: { ...row, latest: expected.latest, status: "current" }, runtime };
}
