/**
 * Project trust bridging.
 *
 * The desktop app hides pi's trust control, so it must keep two promises:
 * a project with gated resources is asked about exactly once, and the answer is
 * stored where pi itself looks for it. Both are verified against a temporary
 * agent directory.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

let agentDir: string;
let trust: typeof import("../src/main/features/trust/trust");

function makeProject(...entries: string[]): string {
	const dir = mkdtempSync(join(tmpdir(), "pidesk-project-"));
	for (const entry of entries) {
		const path = join(dir, ".pi", entry);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, entry.endsWith(".md") || entry.endsWith(".json") ? "{}" : "", "utf8");
	}
	return realpathSync(dir);
}

beforeEach(async () => {
	agentDir = mkdtempSync(join(tmpdir(), "pidesk-agent-"));
	process.env.PI_AGENT_DIR = agentDir;
	// Fresh module instance so the lazily-read env var applies.
	trust = await import("../src/main/features/trust/trust");
});

afterEach(() => {
	rmSync(agentDir, { recursive: true, force: true });
	delete process.env.PI_AGENT_DIR;
});

describe("project trust", () => {
	it("reports no saved decision for an untouched project", () => {
		const project = makeProject();
		expect(trust.getProjectTrust(project)).toBeNull();
	});

	it("asks only when the project actually has gated resources", () => {
		expect(trust.hasTrustRequiringResources(makeProject())).toBe(false);
		expect(trust.hasTrustRequiringResources(makeProject("settings.json"))).toBe(true);
		expect(trust.hasTrustRequiringResources(makeProject("extensions", "x.js"))).toBe(true);
		expect(trust.hasTrustRequiringResources(makeProject("SYSTEM.md"))).toBe(true);
	});

	it("does not gate on a bare .pi directory", () => {
		const project = makeProject();
		mkdirSync(join(project, ".pi"), { recursive: true });
		expect(trust.hasTrustRequiringResources(project)).toBe(false);
	});

	it("round-trips a decision through pi's trust store", () => {
		const project = makeProject("settings.json");
		trust.setProjectTrust(project, true);
		expect(trust.getProjectTrust(project)).toBe(true);

		const stored = JSON.parse(readFileSync(join(agentDir, "trust.json"), "utf8")) as Record<string, unknown>;
		expect(stored[realpathSync(project)]).toBe(true);
	});

	it("writes a store pi can read: sorted keys and a trailing newline", () => {
		const first = makeProject("settings.json");
		const second = makeProject("skills", "a/SKILL.md");
		trust.setProjectTrust(first, false);
		trust.setProjectTrust(second, true);

		const raw = readFileSync(join(agentDir, "trust.json"), "utf8");
		expect(raw.endsWith("\n")).toBe(true);
		const keys = Object.keys(JSON.parse(raw) as Record<string, unknown>);
		expect(keys).toEqual([...keys].sort());
	});

	it("applies a parent decision to a nested directory, like pi", () => {
		const parent = makeProject("settings.json");
		const child = join(parent, "packages", "app");
		mkdirSync(child, { recursive: true });

		trust.setProjectTrust(parent, true);
		expect(trust.getProjectTrust(child)).toBe(true);
	});

	it("forgets a decision when set to null", () => {
		const project = makeProject("settings.json");
		trust.setProjectTrust(project, true);
		trust.setProjectTrust(project, null);
		expect(trust.getProjectTrust(project)).toBeNull();
	});

	it("ignores a corrupted trust store instead of throwing", () => {
		writeFileSync(join(agentDir, "trust.json"), "{not json", "utf8");
		expect(trust.getProjectTrust(makeProject())).toBeNull();
	});
});

describe("trust granted by opening a workspace", () => {
	it("is not written to pi's store, so the CLI still asks separately", () => {
		const project = makeProject("settings.json");
		// The app approves per-process; only an explicit user action persists a decision.
		expect(trust.hasTrustRequiringResources(project)).toBe(true);
		expect(trust.getProjectTrust(project)).toBeNull();
		expect(existsSync(join(agentDir, "trust.json"))).toBe(false);
	});

	it("keeps an explicit opt-out effective on the next start", () => {
		const project = makeProject("settings.json");
		trust.setProjectTrust(project, false);
		// This is what the main process consults to decide `--approve`.
		expect(trust.getProjectTrust(project) === false).toBe(true);
	});

	it("marks only undecided projects with gated resources as session-only", () => {
		const bare = makeProject();
		expect(trust.getProjectTrustState(bare)).toEqual({
			cwd: bare,
			saved: null,
			needsDecision: false,
			sessionOnly: false,
		});

		const project = makeProject("settings.json");
		expect(trust.getProjectTrustState(project)).toEqual({
			cwd: project,
			saved: null,
			needsDecision: true,
			sessionOnly: true,
		});

		trust.setProjectTrust(project, true);
		expect(trust.getProjectTrustState(project)).toEqual({
			cwd: project,
			saved: true,
			needsDecision: true,
			sessionOnly: false,
		});

		trust.setProjectTrust(project, false);
		expect(trust.getProjectTrustState(project)).toEqual({
			cwd: project,
			saved: false,
			needsDecision: true,
			sessionOnly: false,
		});

		trust.setProjectTrust(project, null);
		expect(trust.getProjectTrustState(project)).toEqual({
			cwd: project,
			saved: null,
			needsDecision: true,
			sessionOnly: true,
		});
	});
});
