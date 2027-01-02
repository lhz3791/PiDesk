#!/usr/bin/env node
/**
 * Parse and validate mandatory release notes from CHANGELOG.md (or an explicit
 * --notes / --notes-file override) before building or publishing a release.
 *
 * Usage:
 *   node scripts/release-notes.mjs <version> [--changelog <path>] [--notes <text>] [--notes-file <path>] [--check]
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_CHANGELOG = "CHANGELOG.md";

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const LEVEL2_HEADING = /^##(?!#)\s+(.+?)\s*$/;
const HEADING_VERSION = /^\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s|$|[-–—(:])/;
const PLACEHOLDER_NOTES =
	/^(?:tbd|todo|wip|n\/a|none|pidesk\s+v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/i;

export function normalizeVersion(raw) {
	const trimmed = String(raw ?? "").trim();
	const version = trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
	if (!SEMVER.test(version)) {
		throw new Error(`Invalid version: ${raw}`);
	}
	return version;
}

export function validateReleaseNotes(rawNotes, rawVersion) {
	const version = rawVersion !== undefined ? normalizeVersion(rawVersion) : undefined;
	const label = version ? `v${version}` : "this release";
	const hint = version ? ` Add a \`## [${version}]\` section to ${DEFAULT_CHANGELOG}.` : "";
	const normalized = String(rawNotes ?? "")
		.replaceAll("\r\n", "\n")
		.trim();
	if (!normalized) {
		throw new Error(`Release notes for ${label} cannot be empty.${hint}`);
	}

	const strippedBody = normalized
		.replace(/^#{1,6}\s+.*$/gm, "")
		.replace(/^[-*_]{3,}\s*$/gm, "")
		.trim();
	if (!strippedBody) {
		throw new Error(`Release notes for ${label} must include substantive content, not just headings.${hint}`);
	}
	if (PLACEHOLDER_NOTES.test(normalized) || PLACEHOLDER_NOTES.test(strippedBody)) {
		throw new Error(`Release notes for ${label} cannot be a placeholder ("${strippedBody}").${hint}`);
	}
	return normalized;
}

export function extractChangelogSection(markdown, rawVersion) {
	const version = normalizeVersion(rawVersion);
	const lines = String(markdown ?? "")
		.replaceAll("\r\n", "\n")
		.split("\n");
	const matches = [];

	for (let index = 0; index < lines.length; index++) {
		const headingMatch = LEVEL2_HEADING.exec(lines[index]);
		if (!headingMatch) continue;
		const versionMatch = HEADING_VERSION.exec(headingMatch[1].trim());
		if (versionMatch?.[1] === version) {
			matches.push(index);
		}
	}

	if (matches.length === 0) {
		throw new Error(
			`Missing release notes for version ${version} in ${DEFAULT_CHANGELOG} (expected a \`## [${version}]\` section).`,
		);
	}
	if (matches.length > 1) {
		throw new Error(`Duplicate release notes sections for version ${version} in ${DEFAULT_CHANGELOG}.`);
	}

	const startLine = matches[0] + 1;
	let endLine = lines.length;
	for (let index = startLine; index < lines.length; index++) {
		if (LEVEL2_HEADING.test(lines[index])) {
			endLine = index;
			break;
		}
	}
	return validateReleaseNotes(lines.slice(startLine, endLine).join("\n"), version);
}

export function readReleaseNotesFromChangelog(rawVersion, changelogPath) {
	const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
	const resolvedPath = changelogPath ? resolve(changelogPath) : join(root, DEFAULT_CHANGELOG);
	if (!existsSync(resolvedPath)) {
		throw new Error(`Missing changelog file: ${resolvedPath}`);
	}
	const content = readFileSync(resolvedPath, "utf8");
	return extractChangelogSection(content, rawVersion);
}

export function resolveReleaseNotes({ version, notesArg, notesFileArg, changelogPath }) {
	const normalizedVersion = normalizeVersion(version);
	if (notesFileArg !== undefined) {
		const resolvedFile = resolve(notesFileArg);
		if (!existsSync(resolvedFile)) {
			throw new Error(`Missing release notes file: ${resolvedFile}`);
		}
		return validateReleaseNotes(readFileSync(resolvedFile, "utf8"), normalizedVersion);
	}
	if (notesArg !== undefined) {
		return validateReleaseNotes(notesArg, normalizedVersion);
	}
	return readReleaseNotesFromChangelog(normalizedVersion, changelogPath);
}

function parseCliArgs(argv) {
	const valueFlags = new Set(["--changelog", "--notes", "--notes-file"]);
	const flags = new Map();
	const positional = [];
	let check = false;

	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--check") {
			check = true;
			continue;
		}
		if (valueFlags.has(arg)) {
			const value = argv[++index];
			if (value === undefined) throw new Error(`Missing value for ${arg}`);
			flags.set(arg, value);
			continue;
		}
		if (!arg.startsWith("--")) positional.push(arg);
		else throw new Error(`Unknown flag: ${arg}`);
	}

	const version = positional[0];
	if (!version) {
		throw new Error(
			"Usage: node scripts/release-notes.mjs <version> [--changelog <path>] [--notes <text>] [--notes-file <path>] [--check]",
		);
	}
	return {
		version,
		changelogPath: flags.get("--changelog"),
		notesArg: flags.get("--notes"),
		notesFileArg: flags.get("--notes-file"),
		check,
	};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const options = parseCliArgs(process.argv.slice(2));
	const version = normalizeVersion(options.version);
	const notes = resolveReleaseNotes(options);
	if (options.check) {
		console.log(`Validated release notes for v${version} (${notes.length} chars)`);
	} else {
		process.stdout.write(`${notes}\n`);
	}
}
