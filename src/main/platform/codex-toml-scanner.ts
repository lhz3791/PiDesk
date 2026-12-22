/**
 * TOML value types, safe scanner/parser, and table serializer shared by
 * `~/.codex/config.toml` editors.
 */
export interface TomlRawToken {
	readonly __tomlRaw: string;
}

export type TomlScalar = string | number | boolean | TomlRawToken;
export type TomlValue = TomlScalar | TomlValue[] | TomlTable;
export interface TomlTable {
	[key: string]: TomlValue;
}

export interface ParsedCodexToml {
	root: TomlTable;
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HEX_4 = /^[0-9A-Fa-f]{4}$/;
const HEX_8 = /^[0-9A-Fa-f]{8}$/;

export function isTomlRawToken(value: unknown): value is TomlRawToken {
	return Boolean(value) && typeof value === "object" && typeof (value as TomlRawToken).__tomlRaw === "string";
}

export function isTomlTable(value: unknown): value is TomlTable {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value) && !isTomlRawToken(value);
}

export function isSafeTomlKey(key: string): boolean {
	return !FORBIDDEN_KEYS.has(key);
}

export function formatTomlKey(key: string): string {
	return BARE_KEY.test(key) ? key : formatTomlString(key);
}

export function formatTomlString(value: string): string {
	return JSON.stringify(value);
}

export function formatTomlValue(value: TomlValue): string {
	if (isTomlRawToken(value)) return value.__tomlRaw;
	if (typeof value === "string") return formatTomlString(value);
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
	if (Array.isArray(value)) return `[${value.map((item) => formatTomlValue(item)).join(", ")}]`;
	const entries = Object.entries(value).map(([k, v]) => `${formatTomlKey(k)} = ${formatTomlValue(v)}`);
	return `{ ${entries.join(", ")} }`;
}

export function renderTomlTable(prefix: string[], table: TomlTable): string {
	const base = prefix.map(formatTomlKey).join(".");
	const header = `[${base}]`;
	const scalars: string[] = [];
	const subtables: string[] = [];
	for (const [k, v] of Object.entries(table)) {
		if (isTomlTable(v)) {
			const entries = Object.entries(v);
			if (!entries.length) continue;
			const subLines = [`[${base}.${formatTomlKey(k)}]`];
			for (const [sk, sv] of entries) {
				subLines.push(`${formatTomlKey(sk)} = ${formatTomlValue(sv)}`);
			}
			subtables.push(subLines.join("\n"));
		} else {
			scalars.push(`${formatTomlKey(k)} = ${formatTomlValue(v)}`);
		}
	}
	return [[header, ...scalars].join("\n"), ...subtables].join("\n\n");
}

function unescapeBasicString(raw: string, multiline: boolean): string {
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (ch !== "\\" || i + 1 >= raw.length) {
			out += ch;
			continue;
		}
		const next = raw[++i]!;
		if (multiline && (next === " " || next === "\t" || next === "\r" || next === "\n")) {
			// TOML line-ending backslash trims trailing horizontal whitespace + newline(s).
			let j = i;
			while (j < raw.length && (raw[j] === " " || raw[j] === "\t")) j++;
			if (raw[j] === "\r" || raw[j] === "\n") {
				while (j < raw.length && (raw[j] === " " || raw[j] === "\t" || raw[j] === "\r" || raw[j] === "\n")) j++;
				i = j - 1;
				continue;
			}
			out += next;
		} else if (next === "n") out += "\n";
		else if (next === "r") out += "\r";
		else if (next === "t") out += "\t";
		else if (next === "b") out += "\b";
		else if (next === "f") out += "\f";
		else if (next === '"' || next === "\\") out += next;
		else if (next === "u" && i + 4 < raw.length && HEX_4.test(raw.slice(i + 1, i + 5))) {
			const code = Number.parseInt(raw.slice(i + 1, i + 5), 16);
			if (code < 0xd800 || code > 0xdfff) {
				out += String.fromCharCode(code);
				i += 4;
			}
		} else if (next === "U" && i + 8 < raw.length && HEX_8.test(raw.slice(i + 1, i + 9))) {
			const code = Number.parseInt(raw.slice(i + 1, i + 9), 16);
			if (code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
				out += String.fromCodePoint(code);
				i += 8;
			}
		} else {
			out += next;
		}
	}
	return out;
}

const RAW_SCALAR_TOKEN =
	/^(?:0[xX][0-9A-Fa-f_]+|0[oO][0-7_]+|0[bB][01_]+|[+-]?(?:inf|nan)|\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/;

export class TomlScanner {
	pos = 0;
	constructor(readonly src: string) {}

	eof(): boolean {
		return this.pos >= this.src.length;
	}

	peek(): string {
		return this.src[this.pos] ?? "";
	}

	skipWs(): void {
		while (!this.eof()) {
			const ch = this.src[this.pos]!;
			if (ch === " " || ch === "\t") this.pos++;
			else break;
		}
	}

	skipWsAndComments(): void {
		while (!this.eof()) {
			const ch = this.src[this.pos]!;
			if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") this.pos++;
			else if (ch === "#") {
				while (!this.eof() && this.src[this.pos] !== "\n") this.pos++;
			} else break;
		}
	}

	readKeySegment(): string | null {
		this.skipWs();
		if (this.eof()) return null;
		const ch = this.peek();
		if (ch === '"') return this.readBasicString();
		if (ch === "'") return this.readLiteralString();
		const start = this.pos;
		while (!this.eof() && /[A-Za-z0-9_-]/.test(this.src[this.pos]!)) this.pos++;
		return this.pos > start ? this.src.slice(start, this.pos) : null;
	}

	readKeyPath(): string[] | null {
		const path: string[] = [];
		for (;;) {
			const seg = this.readKeySegment();
			if (seg === null) return null;
			path.push(seg);
			this.skipWs();
			if (this.peek() === ".") {
				this.pos++;
				continue;
			}
			return path;
		}
	}

	readBasicString(): string {
		if (this.src.startsWith('"""', this.pos)) {
			this.pos += 3;
			if (this.peek() === "\r") this.pos++;
			if (this.peek() === "\n") this.pos++;
			let raw = "";
			while (!this.eof()) {
				const ch = this.src[this.pos]!;
				if (ch === "\\") {
					raw += ch;
					this.pos++;
					if (!this.eof()) raw += this.src[this.pos++]!;
					continue;
				}
				if (this.src.startsWith('"""', this.pos)) {
					let quotes = 0;
					while (this.src[this.pos + quotes] === '"') quotes++;
					// Up to two extra quotes belong to the string body before closing `"""`.
					const trailing = Math.max(0, Math.min(2, quotes - 3));
					raw += '"'.repeat(trailing);
					this.pos += trailing + 3;
					return unescapeBasicString(raw, true);
				}
				raw += ch;
				this.pos++;
			}
			return unescapeBasicString(raw, true);
		}
		this.pos++;
		let raw = "";
		while (!this.eof()) {
			const ch = this.src[this.pos++]!;
			if (ch === "\\") {
				raw += ch;
				if (!this.eof()) raw += this.src[this.pos++]!;
				continue;
			}
			if (ch === '"') break;
			raw += ch;
		}
		return unescapeBasicString(raw, false);
	}

	readLiteralString(): string {
		if (this.src.startsWith("'''", this.pos)) {
			this.pos += 3;
			if (this.peek() === "\r") this.pos++;
			if (this.peek() === "\n") this.pos++;
			let raw = "";
			while (!this.eof()) {
				if (this.src.startsWith("'''", this.pos)) {
					let quotes = 0;
					while (this.src[this.pos + quotes] === "'") quotes++;
					const trailing = Math.max(0, Math.min(2, quotes - 3));
					raw += "'".repeat(trailing);
					this.pos += trailing + 3;
					return raw;
				}
				raw += this.src[this.pos++]!;
			}
			return raw;
		}
		this.pos++;
		const start = this.pos;
		while (!this.eof() && this.src[this.pos] !== "'") this.pos++;
		const body = this.src.slice(start, this.pos);
		if (!this.eof()) this.pos++;
		return body;
	}

	readValue(): TomlValue | undefined {
		this.skipWs();
		if (this.eof()) return undefined;
		const ch = this.peek();
		if (ch === '"') return this.readBasicString();
		if (ch === "'") return this.readLiteralString();
		if (ch === "[") return this.readArray();
		if (ch === "{") return this.readInlineTable();
		const start = this.pos;
		while (!this.eof()) {
			const c = this.src[this.pos]!;
			if (c === "\n" || c === "\r" || c === "," || c === "]" || c === "}" || c === "#") break;
			this.pos++;
		}
		const token = this.src.slice(start, this.pos).trim();
		if (token === "true") return true;
		if (token === "false") return false;
		const numCandidate = token.replaceAll("_", "");
		if (/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(numCandidate)) {
			const num = Number(numCandidate);
			if (Number.isFinite(num)) return num;
		}
		if (RAW_SCALAR_TOKEN.test(token)) return { __tomlRaw: token };
		return token || undefined;
	}

	readArray(): TomlValue[] {
		this.pos++; // skip '['
		const out: TomlValue[] = [];
		for (;;) {
			this.skipWsAndComments();
			if (this.eof()) break;
			if (this.peek() === "]") {
				this.pos++;
				break;
			}
			const item = this.readValue();
			if (item !== undefined) out.push(item);
			this.skipWsAndComments();
			if (this.peek() === ",") {
				this.pos++;
				continue;
			}
			if (this.peek() === "]") {
				this.pos++;
				break;
			}
			if (item === undefined) break;
		}
		return out;
	}

	readInlineTable(): TomlTable {
		this.pos++; // skip '{'
		const table: TomlTable = {};
		for (;;) {
			this.skipWsAndComments();
			if (this.eof()) break;
			if (this.peek() === "}") {
				this.pos++;
				break;
			}
			const keyPath = this.readKeyPath();
			if (!keyPath) break;
			this.skipWs();
			if (this.peek() !== "=") break;
			this.pos++;
			const value = this.readValue();
			if (value !== undefined) assignNested(table, keyPath, value);
			this.skipWsAndComments();
			if (this.peek() === ",") {
				this.pos++;
				continue;
			}
			if (this.peek() === "}") {
				this.pos++;
				break;
			}
			break;
		}
		return table;
	}

	skipToNextLine(): void {
		while (!this.eof() && this.src[this.pos] !== "\n") this.pos++;
		if (!this.eof()) this.pos++;
	}
}

export function ensureNested(root: TomlTable, path: string[]): TomlTable | null {
	let cursor: TomlTable = root;
	for (const seg of path) {
		if (!isSafeTomlKey(seg)) return null;
		const existing = Object.hasOwn(cursor, seg) ? cursor[seg] : undefined;
		if (isTomlTable(existing)) {
			cursor = existing;
		} else {
			const next: TomlTable = {};
			cursor[seg] = next;
			cursor = next;
		}
	}
	return cursor;
}

export function assignNested(target: TomlTable, path: string[], value: TomlValue): void {
	if (!path.length || path.some((seg) => !isSafeTomlKey(seg))) return;
	if (path.length === 1) {
		target[path[0]!] = value;
		return;
	}
	const parent = ensureNested(target, path.slice(0, -1));
	if (parent) parent[path[path.length - 1]!] = value;
}

export function parseHeaderLine(line: string): string[] | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("[") || trimmed.startsWith("[[")) return null;
	const scanner = new TomlScanner(trimmed.slice(1));
	const path = scanner.readKeyPath();
	if (!path?.length) return null;
	scanner.skipWs();
	if (scanner.peek() !== "]") return null;
	scanner.pos++;
	scanner.skipWs();
	if (!scanner.eof() && scanner.peek() !== "#") return null;
	return path;
}

export function parseArrayHeaderLine(line: string): string[] | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("[[")) return null;
	const scanner = new TomlScanner(trimmed.slice(2));
	const path = scanner.readKeyPath();
	if (!path?.length) return null;
	scanner.skipWs();
	if (!scanner.src.startsWith("]]", scanner.pos)) return null;
	scanner.pos += 2;
	scanner.skipWs();
	if (!scanner.eof() && scanner.peek() !== "#") return null;
	return path;
}

export function parseCodexToml(source: string): ParsedCodexToml {
	const clean = source.replace(/^\uFEFF/, "");
	const root: TomlTable = {};
	let current: TomlTable = root;
	let inArrayTable = false;
	const scanner = new TomlScanner(clean);

	while (!scanner.eof()) {
		scanner.skipWsAndComments();
		if (scanner.eof()) break;
		const lineStart = scanner.pos;
		const nl = clean.indexOf("\n", lineStart);
		const line = nl < 0 ? clean.slice(lineStart) : clean.slice(lineStart, nl);
		if (line.trimStart().startsWith("[")) {
			const arrHeader = parseArrayHeaderLine(line);
			if (arrHeader) {
				inArrayTable = true;
				scanner.pos = nl < 0 ? clean.length : nl + 1;
				continue;
			}
			const header = parseHeaderLine(line);
			if (header) {
				inArrayTable = false;
				current = ensureNested(root, header) ?? root;
				scanner.pos = nl < 0 ? clean.length : nl + 1;
				continue;
			}
		}
		if (inArrayTable) {
			const keyPath = scanner.readKeyPath();
			if (keyPath && (scanner.skipWs(), scanner.peek() === "=")) {
				scanner.pos++;
				scanner.readValue();
			}
			scanner.skipToNextLine();
			continue;
		}
		const keyPath = scanner.readKeyPath();
		if (!keyPath) {
			scanner.skipToNextLine();
			continue;
		}
		scanner.skipWs();
		if (scanner.peek() !== "=") {
			scanner.skipToNextLine();
			continue;
		}
		scanner.pos++;
		const value = scanner.readValue();
		if (value !== undefined) assignNested(current, keyPath, value);
		scanner.skipToNextLine();
	}
	return { root };
}

export function getTable(doc: ParsedCodexToml, path: string[]): TomlTable | undefined {
	let cursor: TomlValue = doc.root;
	for (const seg of path) {
		if (!isSafeTomlKey(seg) || !isTomlTable(cursor) || !Object.hasOwn(cursor, seg)) return undefined;
		cursor = cursor[seg]!;
	}
	return isTomlTable(cursor) ? cursor : undefined;
}
