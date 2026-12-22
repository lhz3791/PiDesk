/**
 * Lossless block-based TOML reader/editor tailored for `~/.codex/config.toml`.
 *
 * Untouched top-level lines and `[table]` blocks (such as `[marketplaces.*]`,
 * `[plugins.*]`, `[desktop]`, `[projects.*]`, `[tui]`, multiline strings, and
 * comments) are kept byte-for-byte intact when updating MCP servers, providers,
 * or default model.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic-write";
import {
	formatTomlKey,
	formatTomlString,
	formatTomlValue,
	getTable,
	isSafeTomlKey,
	isTomlTable,
	parseArrayHeaderLine,
	parseCodexToml,
	parseHeaderLine,
	renderTomlTable,
	TomlScanner,
	type ParsedCodexToml,
	type TomlScalar,
	type TomlTable,
	type TomlValue,
} from "./codex-toml-scanner";

export {
	formatTomlKey,
	formatTomlString,
	formatTomlValue,
	getTable,
	isSafeTomlKey,
	isTomlTable,
	parseCodexToml,
	renderTomlTable,
	type ParsedCodexToml,
	type TomlScalar,
	type TomlTable,
	type TomlValue,
};

export function codexConfigPath(): string {
	const home = process.env.CODEX_HOME?.trim();
	return join(home || join(homedir(), ".codex"), "config.toml");
}

export function readCodexConfigText(path: string): { exists: boolean; text: string } {
	if (!existsSync(path)) return { exists: false, text: "" };
	return { exists: true, text: readFileSync(path, "utf8") };
}

export function writeCodexConfigText(path: string, content: string): void {
	const normalized = content.length === 0 ? "" : content.endsWith("\n") ? content : `${content}\n`;
	writeFileAtomic(path, normalized, 0o600);
}

interface RawStatement {
	keyPath: string[] | null;
	raw: string;
}

interface RawSection {
	path: string[] | null;
	isArray: boolean;
	raw: string;
}

function splitBom(source: string): { bom: string; body: string } {
	return source.startsWith("\uFEFF") ? { bom: "\uFEFF", body: source.slice(1) } : { bom: "", body: source };
}

/** Scans TOML statements while respecting multiline strings, comments, and arrays. */
function scanStatements(source: string): RawStatement[] {
	const out: RawStatement[] = [];
	const scanner = new TomlScanner(source);
	while (!scanner.eof()) {
		const start = scanner.pos;
		const nl = source.indexOf("\n", start);
		const line = nl < 0 ? source.slice(start) : source.slice(start, nl + 1);
		const trimmed = line.trimStart();
		if (!trimmed || trimmed.startsWith("#")) {
			scanner.pos = nl < 0 ? source.length : nl + 1;
			out.push({ keyPath: null, raw: source.slice(start, scanner.pos) });
			continue;
		}
		const keyPath = scanner.readKeyPath();
		if (!keyPath) {
			scanner.skipToNextLine();
			out.push({ keyPath: null, raw: source.slice(start, scanner.pos) });
			continue;
		}
		scanner.skipWs();
		if (scanner.peek() !== "=") {
			scanner.skipToNextLine();
			out.push({ keyPath: null, raw: source.slice(start, scanner.pos) });
			continue;
		}
		scanner.pos++;
		scanner.readValue();
		scanner.skipToNextLine();
		out.push({ keyPath, raw: source.slice(start, scanner.pos) });
	}
	return out;
}

function splitSections(source: string): RawSection[] {
	if (!source) return [{ path: null, isArray: false, raw: "" }];
	const sections: RawSection[] = [];
	const scanner = new TomlScanner(source);
	let currentPath: string[] | null = null;
	let currentIsArray = false;
	let sectionStart = 0;

	while (!scanner.eof()) {
		const lineStart = scanner.pos;
		const nl = source.indexOf("\n", lineStart);
		const line = nl < 0 ? source.slice(lineStart) : source.slice(lineStart, nl + 1);
		const trimmed = line.trimStart();
		if (trimmed.startsWith("[")) {
			const arrHeader = parseArrayHeaderLine(line);
			const header = arrHeader ? null : parseHeaderLine(line);
			if (arrHeader || header) {
				// Attach standalone comments immediately before a header to the new section
				// so deleting/replacing the previous section does not erase them.
				const prevChunk = source.slice(sectionStart, lineStart);
				const splitAt = trailingCommentOffset(prevChunk);
				if (splitAt > 0 || sections.length === 0) {
					sections.push({ path: currentPath, isArray: currentIsArray, raw: prevChunk.slice(0, splitAt) });
				}
				sectionStart = sectionStart + splitAt;
				currentPath = arrHeader ?? header;
				currentIsArray = Boolean(arrHeader);
				scanner.pos = nl < 0 ? source.length : nl + 1;
				continue;
			}
		}
		if (!trimmed || trimmed.startsWith("#")) {
			scanner.pos = nl < 0 ? source.length : nl + 1;
			continue;
		}
		const keyPath = scanner.readKeyPath();
		if (keyPath && (scanner.skipWs(), scanner.peek() === "=")) {
			scanner.pos++;
			scanner.readValue();
		}
		scanner.skipToNextLine();
	}
	sections.push({ path: currentPath, isArray: currentIsArray, raw: source.slice(sectionStart) });
	return sections;
}

function trailingCommentOffset(chunk: string): number {
	const lines = chunk.match(/[^\n]*\n|[^\n]+/g) ?? [];
	let i = lines.length;
	while (i > 0 && /^\s*#/.test(lines[i - 1]!)) i--;
	if (i === lines.length) return chunk.length;
	return lines.slice(0, i).join("").length;
}

function pathStartsWith(path: string[] | null, prefix: string[]): boolean {
	if (!path || path.length < prefix.length) return false;
	return prefix.every((seg, i) => path[i] === seg);
}

/** Strips dotted/inline statements matching `prefix` inside a section body. */
function stripInlineEntries(section: RawSection, prefix: string[]): string {
	const full = section.raw;
	if (!section.path) {
		const kept = scanStatements(full).filter((s) => !pathStartsWith(s.keyPath, prefix));
		return kept.map((s) => s.raw).join("");
	}
	const scanner = new TomlScanner(full);
	let bodyStart = 0;
	while (!scanner.eof()) {
		const lineStart = scanner.pos;
		const nl = full.indexOf("\n", lineStart);
		const line = nl < 0 ? full.slice(lineStart) : full.slice(lineStart, nl + 1);
		if (parseHeaderLine(line) || parseArrayHeaderLine(line)) {
			bodyStart = nl < 0 ? full.length : nl + 1;
			break;
		}
		scanner.pos = nl < 0 ? full.length : nl + 1;
	}
	const headerPart = full.slice(0, bodyStart);
	const bodyPart = full.slice(bodyStart);
	const basePath = section.path;
	const kept = scanStatements(bodyPart).filter(
		(s) => !s.keyPath || !pathStartsWith([...basePath, ...s.keyPath], prefix),
	);
	return headerPart + kept.map((s) => s.raw).join("");
}

/** Updates or removes a single top-level scalar string key without touching any table block. */
export function setTopLevelString(source: string, key: string, value: string | null): string {
	const { bom, body } = splitBom(source);
	const sections = splitSections(body);
	const head = sections[0] ?? { path: null, isArray: false, raw: "" };
	const stmts = scanStatements(head.raw);
	const idx = stmts.findIndex((s) => s.keyPath?.length === 1 && s.keyPath[0] === key);
	if (value === null) {
		if (idx >= 0) stmts.splice(idx, 1);
	} else {
		const assignment = `${formatTomlKey(key)} = ${formatTomlString(value)}\n`;
		if (idx >= 0) stmts[idx] = { keyPath: [key], raw: assignment };
		else stmts.unshift({ keyPath: [key], raw: assignment });
	}
	const nextHead = stmts.map((s) => s.raw).join("");
	const tail = sections
		.slice(1)
		.map((s) => s.raw)
		.join("");
	if (nextHead && tail && !nextHead.endsWith("\n\n") && !tail.startsWith("\n")) {
		return `${bom}${nextHead}\n${tail}`;
	}
	return `${bom}${nextHead}${tail}`;
}

/** Replaces every table section under `prefix` and strips matching dotted/inline keys. */
export function replaceTableGroup(source: string, prefix: string[], rendered: string | null): string {
	const { bom, body } = splitBom(source);
	const sections = splitSections(body);
	const kept: RawSection[] = [];
	let insertAt = -1;
	for (const sec of sections) {
		if (!sec.isArray && pathStartsWith(sec.path, prefix)) {
			if (insertAt < 0) insertAt = kept.length;
			continue;
		}
		if (!sec.isArray && (sec.path === null || pathStartsWith(prefix, sec.path))) {
			const cleaned = stripInlineEntries(sec, prefix);
			if (cleaned !== sec.raw) {
				if (insertAt < 0) insertAt = kept.length + (sec.path === null ? 1 : 0);
				// Drop an empty parent table header only if it has no remaining entries.
				const trimmed = cleaned.trim();
				if (sec.path && trimmed === `[${sec.path.map(formatTomlKey).join(".")}]`) {
					continue;
				}
				kept.push({ ...sec, raw: cleaned });
				continue;
			}
		}
		kept.push(sec);
	}
	const block = rendered?.trim() ? `${rendered.trim()}\n` : "";
	if (block) {
		const idx = insertAt >= 0 ? Math.min(insertAt, kept.length) : kept.length;
		const prev = kept[idx - 1]?.raw ?? "";
		const leading = idx > 0 && prev && !prev.endsWith("\n\n") ? (prev.endsWith("\n") ? "\n" : "\n\n") : "";
		const next = kept[idx]?.raw ?? "";
		const trailing = next && !next.startsWith("\n") ? "\n" : "";
		kept.splice(idx, 0, { path: prefix, isArray: false, raw: `${leading}${block}${trailing}` });
	}
	return (
		bom +
		kept
			.map((s) => s.raw)
			.join("")
			.replace(/^\n+/, "")
	);
}
