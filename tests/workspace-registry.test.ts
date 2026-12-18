/**
 * Open workspaces.
 *
 * The renderer shows one folder at a time while the pi processes of the others
 * keep running. The registry is the boundary for that: a scoped call may only
 * name a folder the user actually opened, the last one cannot be dropped, and a
 * restart restores the list.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WorkspaceRegistry } from "../src/main/features/workspace/registry";
import { launchWorkspacePath } from "../src/main/features/workspace/workspace";

function folders(): string {
	const root = mkdtempSync(join(tmpdir(), "pidesk-registry-"));
	mkdirSync(join(root, "api"));
	mkdirSync(join(root, "web"));
	writeFileSync(join(root, "notes.txt"), "");
	return root;
}

describe("WorkspaceRegistry", () => {
	it("lists opened folders under their basename", () => {
		const root = folders();
		const registry = new WorkspaceRegistry();
		expect(registry.add(join(root, "api"))).toEqual({ ok: true, cwd: join(root, "api") });
		expect(registry.add(join(root, "web"))).toEqual({ ok: true, cwd: join(root, "web") });
		expect(registry.list().map((entry) => entry.label)).toEqual(["api", "web"]);
	});

	it("rejects missing folders and files", () => {
		const root = folders();
		const registry = new WorkspaceRegistry();
		expect(registry.add(join(root, "nope"))).toEqual({ ok: false, reason: "missing" });
		expect(registry.add(join(root, "notes.txt"))).toEqual({ ok: false, reason: "not-directory" });
		expect(registry.list()).toEqual([]);
	});

	it("keeps an already open folder in place and only activates it", () => {
		const root = folders();
		const registry = new WorkspaceRegistry([join(root, "api"), join(root, "web")]);
		registry.setActive(join(root, "api"));
		expect(registry.add(join(root, "web")).ok).toBe(true);
		expect(registry.list().map((entry) => entry.cwd)).toEqual([join(root, "api"), join(root, "web")]);
		expect(registry.active()?.cwd).toBe(join(root, "web"));
	});

	it("opens a folder a background process reported without moving the view", () => {
		const root = folders();
		const registry = new WorkspaceRegistry([join(root, "api")]);
		registry.setActive(join(root, "api"));
		expect(registry.add(join(root, "web"), false).ok).toBe(true);
		expect(registry.active()?.cwd).toBe(join(root, "api"));
		expect(registry.list().map((entry) => entry.cwd)).toEqual([join(root, "api"), join(root, "web")]);
	});

	it("answers which folder is open, and which one is not", () => {
		const root = folders();
		const registry = new WorkspaceRegistry([join(root, "api")]);
		expect(registry.hasCwd(join(root, "api"))).toBe(true);
		expect(registry.keyOf(join(root, "web"))).toBeUndefined();
		expect(registry.hasCwd(join(root, "web"))).toBe(false);
	});

	it("cannot drop the last folder", () => {
		const root = folders();
		const registry = new WorkspaceRegistry([join(root, "api")]);
		expect(registry.remove(join(root, "api"))).toBe(false);
		expect(registry.list()).toHaveLength(1);
	});

	it("drops a folder and moves the active one to what is left", () => {
		const root = folders();
		const registry = new WorkspaceRegistry([join(root, "api"), join(root, "web")]);
		registry.setActive(join(root, "web"));
		expect(registry.remove(join(root, "web"))).toBe(true);
		expect(registry.list().map((entry) => entry.cwd)).toEqual([join(root, "api")]);
		expect(registry.active()?.cwd).toBe(join(root, "api"));
	});

	it("disambiguates two folders that share a basename", () => {
		const left = mkdtempSync(join(tmpdir(), "pidesk-left-"));
		const right = mkdtempSync(join(tmpdir(), "pidesk-right-"));
		mkdirSync(join(left, "app"));
		mkdirSync(join(right, "app"));
		const registry = new WorkspaceRegistry([join(left, "app"), join(right, "app")]);
		const labels = registry.list().map((entry) => entry.label);
		expect(labels[0]).not.toBe(labels[1]);
		// The parent's name is what tells two `app` folders apart.
		expect(labels[0]!.endsWith("/app")).toBe(true);
		expect(labels[1]!.endsWith("/app")).toBe(true);
	});

	it("reorders open folders while preserving membership and the active folder", () => {
		const root = folders();
		mkdirSync(join(root, "docs"));
		const api = join(root, "api");
		const web = join(root, "web");
		const docs = join(root, "docs");
		const registry = new WorkspaceRegistry([api, web, docs]);
		registry.setActive(web);

		expect(registry.reorder([docs, api, web])).toBe(true);
		expect(registry.list().map((entry) => entry.cwd)).toEqual([docs, api, web]);
		expect(registry.active()?.cwd).toBe(web);

		// A matching order is a no-op so callers skip redundant disk writes.
		expect(registry.reorder([docs, api, web])).toBe(false);

		// Unknown keys are ignored and omitted open folders remain at the end.
		expect(registry.reorder(["/unknown", web, web])).toBe(true);
		expect(registry.list().map((entry) => entry.cwd)).toEqual([web, docs, api]);
	});
});

describe("launch folder", () => {
	const onDisk =
		(...paths: string[]) =>
		(candidate: string) =>
			paths.includes(candidate);

	it("opens the folder the view was on, not the last one that booted", () => {
		// A switch answers before pi loads the target's session, so `lastCwd` still
		// names the folder the user left; launching there lost the switch.
		expect(launchWorkspacePath({ activeWorkspace: "/b", lastCwd: "/a" }, onDisk("/a", "/b"))).toBe("/b");
	});

	it("falls back to the last booted folder when the view's folder is gone", () => {
		expect(launchWorkspacePath({ activeWorkspace: "/gone", lastCwd: "/a" }, onDisk("/a"))).toBe("/a");
	});

	it("has no answer before a folder was ever opened", () => {
		expect(launchWorkspacePath({}, onDisk("/a"))).toBeUndefined();
	});
});
