/**
 * Shared OpenCode user configuration (`opencode.json` / `opencode.jsonc`) and
 * `auth.json` helpers. Supports JSONC comments, trailing commas, UTF-8 BOM,
 * `$OPENCODE_CONFIG`, and symlink-safe atomic writes.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { stripJsonComments } from "@shared/domain/model-providers";

import { writeFileAtomic } from "./atomic-write";

export const OPENCODE_SCHEMA_URL = "https://opencode.ai/config.json";
export type RawObject = Record<string, unknown>;

export function isPlainRecord(value: unknown): value is RawObject {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function xdgDir(envName: "XDG_CONFIG_HOME" | "XDG_DATA_HOME", fallback: string): string {
	const raw = process.env[envName]?.trim();
	// Per the XDG Base Directory specification, relative paths must be ignored.
	return raw && isAbsolute(raw) ? raw : fallback;
}

export function opencodeConfigPath(): string {
	const explicit = process.env.OPENCODE_CONFIG?.trim();
	if (explicit) return explicit;
	const dir = join(xdgDir("XDG_CONFIG_HOME", join(homedir(), ".config")), "opencode");
	const jsonPath = join(dir, "opencode.json");
	const jsoncPath = join(dir, "opencode.jsonc");
	if (existsSync(jsonPath)) return jsonPath;
	if (existsSync(jsoncPath)) return jsoncPath;
	return jsonPath;
}

export function opencodeAuthPath(): string {
	return join(xdgDir("XDG_DATA_HOME", join(homedir(), ".local", "share")), "opencode", "auth.json");
}

export function readOpenCodeConfig(path: string): { exists: boolean; raw: RawObject } {
	if (!existsSync(path)) return { exists: false, raw: {} };
	const source = readFileSync(path, "utf8");
	if (!source.trim()) return { exists: true, raw: {} };
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripJsonComments(source.replace(/^\uFEFF/, "")));
	} catch {
		throw new Error(`${path} is not valid JSON`);
	}
	if (!isPlainRecord(parsed)) throw new Error(`${path} must contain a JSON object`);
	return { exists: true, raw: { ...parsed } };
}

export function writeOpenCodeConfig(path: string, raw: RawObject): void {
	const out: RawObject = raw.$schema ? raw : { $schema: OPENCODE_SCHEMA_URL, ...raw };
	writeFileAtomic(path, `${JSON.stringify(out, null, 2)}\n`, 0o600);
}

export function readOpenCodeAuth(path = opencodeAuthPath()): RawObject {
	if (!existsSync(path)) return {};
	try {
		const parsed: unknown = JSON.parse(stripJsonComments(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
		return isPlainRecord(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

export function storedOpenCodeAuthKey(providerId: string, auth = readOpenCodeAuth()): string | undefined {
	if (!Object.hasOwn(auth, providerId)) return undefined;
	const entry = auth[providerId];
	if (!isPlainRecord(entry)) return undefined;
	if (typeof entry.key === "string" && entry.key.trim()) return entry.key.trim();
	if (typeof entry.access === "string" && entry.access.trim()) return entry.access.trim();
	return undefined;
}
