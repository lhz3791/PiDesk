export const DEFAULT_CHANGELOG: string;
export function normalizeVersion(raw: string): string;
export function validateReleaseNotes(rawNotes: string | undefined, rawVersion?: string): string;
export function extractChangelogSection(markdown: string, rawVersion: string): string;
export function readReleaseNotesFromChangelog(rawVersion: string, changelogPath?: string): string;
export function resolveReleaseNotes(options: {
	version: string;
	notesArg?: string;
	notesFileArg?: string;
	changelogPath?: string;
}): string;
