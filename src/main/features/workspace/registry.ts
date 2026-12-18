/**
 * Folders the app keeps open at once.
 *
 * The renderer shows one workspace at a time, while the pi processes of every
 * open folder stay alive in the background. This registry is what makes that
 * safe: any folder a renderer names — files, git — has to be one of
 * these, so the panel can follow the workspace on screen without becoming a way
 * to read an arbitrary directory. The list is also what survives a restart.
 */
import { statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import type { OpenWorkspace, WorkspaceResolution } from "@shared/protocol/types";

export class WorkspaceRegistry {
	private entries: OpenWorkspace[] = [];
	private activeKey: string | undefined;

	constructor(initial: readonly string[] = []) {
		for (const cwd of initial) this.adopt(cwd);
	}

	list(): OpenWorkspace[] {
		return [...this.entries];
	}

	active(): OpenWorkspace | undefined {
		return this.entries.find((entry) => entry.key === this.activeKey);
	}

	/** Unknown keys are ignored: the active folder is a view, not a stored id. */
	setActive(key: string): void {
		if (this.entries.some((entry) => entry.key === key)) this.activeKey = key;
	}

	hasCwd(cwd: string): boolean {
		return this.keyOf(cwd) !== undefined;
	}

	/** The key of an open folder, for resolving a path a dialog handed back. */
	keyOf(cwd: string): string | undefined {
		const target = resolve(cwd);
		return this.entries.find((entry) => entry.cwd === target)?.key;
	}

	/**
	 * Opens a folder alongside the others. An already open folder keeps its place,
	 * so reopening the folder on screen never reshuffles the switcher. `activate`
	 * is off when a background run reports its folder: that must not steal focus.
	 */
	add(input: string, activate = true): WorkspaceResolution {
		const cwd = resolve(input);
		try {
			if (!statSync(cwd).isDirectory()) return { ok: false, reason: "not-directory" };
		} catch {
			return { ok: false, reason: "missing" };
		}
		this.adopt(cwd);
		if (activate) this.setActive(cwd);
		return { ok: true, cwd };
	}

	/** The last folder cannot be dropped: the app would have no workspace at all. */
	remove(key: string): boolean {
		if (this.entries.length <= 1) return false;
		const index = this.entries.findIndex((entry) => entry.key === key);
		if (index < 0) return false;
		this.entries.splice(index, 1);
		if (this.activeKey === key) this.activeKey = this.entries[0]?.key;
		this.relabel();
		return true;
	}

	/**
	 * Reorders the open folders to match `order`.
	 *
	 * Unknown keys are ignored and any open folder omitted from `order` stays at
	 * the end in its previous relative order, so reordering can never add or drop
	 * a workspace. Returns true when the order actually changed.
	 */
	reorder(order: readonly string[]): boolean {
		if (this.entries.length <= 1) return false;
		const byKey = new Map(this.entries.map((entry) => [entry.key, entry]));
		const next: OpenWorkspace[] = [];
		const seen = new Set<string>();
		for (const key of order) {
			if (seen.has(key)) continue;
			const entry = byKey.get(key);
			if (!entry) continue;
			seen.add(key);
			next.push(entry);
		}
		for (const entry of this.entries) {
			if (!seen.has(entry.key)) next.push(entry);
		}
		const changed = next.some((entry, index) => entry.key !== this.entries[index]?.key);
		if (!changed) return false;
		this.entries = next;
		this.relabel();
		return true;
	}

	/** Adds without validating, for startup: stored folders are checked by `add`. */
	private adopt(cwd: string): void {
		if (this.entries.some((entry) => entry.cwd === cwd)) return;
		this.entries.push({ key: cwd, cwd, label: basename(cwd) || cwd });
		this.relabel();
	}

	/**
	 * Folder names are unique in the switcher: two projects that share a basename
	 * get their parent's name, and only a full path is guaranteed to differ.
	 */
	private relabel(): void {
		const bases = this.entries.map((entry) => basename(entry.cwd) || entry.cwd);
		const taken = new Map<string, number>();
		for (const base of bases) taken.set(base, (taken.get(base) ?? 0) + 1);
		const used = new Set<string>();
		this.entries.forEach((entry, index) => {
			const base = bases[index]!;
			let label = (taken.get(base) ?? 0) > 1 ? `${basename(dirname(entry.cwd))}/${base}` : base;
			if (used.has(label)) label = entry.cwd;
			used.add(label);
			entry.label = label;
		});
	}
}
