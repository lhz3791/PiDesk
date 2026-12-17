/**
 * pi's own model catalog, read from the installation the app runs.
 *
 * pi ships the specs of every model it supports next to its CLI
 * (`@earendil-works/pi-ai/dist/providers/data/*.json`). Reading them is what lets
 * a fetched listing arrive with real context windows and thinking flags instead
 * of pi's defaults, and it stays in step with the pi version in use — no second
 * catalog for this app to keep current. The sibling provider modules carry the
 * display names the built-in tab shows.
 *
 * The specs describe public models, not host state, so the local installation
 * answers for a remote agent too. When pi cannot be found the index is empty and
 * the form says the numbers need a human; a listing never fails over this.
 */
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { indexKnownModels, type KnownModelIndex } from "@shared/domain/model-specs";

import { resolvePiRuntime } from "../runtime";

/** Where pi's package keeps the generated catalogs, nested or hoisted. */
const CATALOG_TAILS = [
	join("node_modules", "@earendil-works", "pi-ai", "dist", "providers", "data"),
	join("..", "pi-ai", "dist", "providers", "data"),
];

export interface KnownCatalog {
	documents: unknown[];
	/** Built-in provider id to its display name, when pi's provider modules name it. */
	names: Record<string, string>;
	index: KnownModelIndex;
}

const EMPTY: KnownCatalog = { documents: [], names: {}, index: new Map() };

/** One catalog per directory; a pi update lands in a new version path. */
const cache = new Map<string, Promise<KnownCatalog>>();

/** The `pi-coding-agent` package directory a resolved CLI entry point lives in. */
function packageDirOf(cliPath: string): string | undefined {
	let dir = dirname(cliPath);
	for (let depth = 0; depth < 4; depth++) {
		if (basename(dir) === "pi-coding-agent") return dir;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return undefined;
}

async function readProviderNames(dir: string): Promise<Record<string, string>> {
	const names: Record<string, string> = {};
	let files: string[];
	try {
		files = (await readdir(dir)).filter((name) => name.endsWith(".js") && !name.endsWith(".models.js"));
	} catch {
		return names;
	}
	await Promise.all(
		files.map(async (name) => {
			try {
				const source = await readFile(join(dir, name), "utf8");
				const match = /createProvider\(\{\s*id:\s*"([^"]+)",\s*name:\s*"([^"]+)"/.exec(source);
				if (match) names[match[1]!] = match[2]!;
			} catch {
				// A provider without a readable module keeps its id as the label.
			}
		}),
	);
	return names;
}

async function readCatalog(dir: string): Promise<KnownCatalog> {
	let names: string[];
	try {
		names = (await readdir(dir)).filter((name) => name.endsWith(".json"));
	} catch {
		return EMPTY;
	}
	const parsed = await Promise.all(
		names.map(async (name) => {
			try {
				return JSON.parse(await readFile(join(dir, name), "utf8")) as unknown;
			} catch {
				// One unreadable catalog costs its own models, not the whole index.
				return undefined;
			}
		}),
	);
	const documents = parsed.filter((document): document is unknown => document !== undefined);
	const providerNames = await readProviderNames(dirname(dir));
	return { documents, names: providerNames, index: indexKnownModels(documents) };
}

/**
 * The catalog documents and provider display names of the pi in use, or an empty
 * catalog when none can be found.
 */
export async function knownCatalog(): Promise<KnownCatalog> {
	let cliPath: string;
	try {
		cliPath = (await resolvePiRuntime(process.cwd(), undefined, "manifest")).cliPath;
	} catch {
		return EMPTY;
	}
	const packageDir = packageDirOf(cliPath);
	if (!packageDir) return EMPTY;
	for (const tail of CATALOG_TAILS) {
		const dir = join(packageDir, tail);
		let loaded = cache.get(dir);
		if (!loaded) {
			loaded = readCatalog(dir);
			cache.set(dir, loaded);
		}
		const catalog = await loaded;
		if (catalog.index.size) return catalog;
	}
	return EMPTY;
}

/**
 * The index of models pi knows, or an empty one when there is no catalog.
 *
 * Resolution is the runtime's own (setting, bundled CLI, workspace, PATH,
 * managed install), so the specs come from the same pi the sessions run.
 */
export async function knownModels(): Promise<KnownModelIndex> {
	return (await knownCatalog()).index;
}
