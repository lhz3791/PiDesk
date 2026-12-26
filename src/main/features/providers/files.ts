/**
 * The three local files a model provider lives in: `models.json` (the
 * endpoints), `auth.json` (the keys) and `settings.json` (which model a new
 * session starts with).
 */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { parseAgentSettings, type AgentSettingsDocument, AGENT_SETTINGS_FILE } from "@shared/domain/agent-settings";
import { AUTH_FILE, MODELS_FILE, parseModelsDocument, type ModelsDocument } from "@shared/domain/model-providers";

import { piAgentDir } from "../../platform/pi-dir";
import { parseAuth } from "./auth";

/** The local agent's model file, in the directory pi itself reads. */
export function localModelsPath(): string {
	return join(piAgentDir(), MODELS_FILE);
}

export function localAuthPath(): string {
	return join(piAgentDir(), AUTH_FILE);
}

/** Atomic replace, like the trust store: a torn write makes pi drop every provider. */
function writeLocalFile(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.${randomUUID()}.tmp`;
	writeFileSync(temporary, content, { encoding: "utf8", mode: 0o600 });
	renameSync(temporary, path);
}

/** The files of the local agent, as the provider forms need them. */
export interface ProviderFiles {
	modelsPath: string;
	authPath: string;
	settingsPath: string;
	readModels: () => Promise<string | undefined>;
	readAuth: () => Promise<string | undefined>;
	readSettings: () => Promise<string | undefined>;
	writeModels: (content: string) => Promise<void>;
	writeAuth: (content: string) => Promise<void>;
	writeSettings: (content: string) => Promise<void>;
}

export function localProviderFiles(): ProviderFiles {
	const modelsPath = localModelsPath();
	const authPath = localAuthPath();
	const settingsPath = join(piAgentDir(), AGENT_SETTINGS_FILE);
	const read = (path: string) => Promise.resolve(existsSync(path) ? readFileSync(path, "utf8") : undefined);
	return {
		modelsPath,
		authPath,
		settingsPath,
		readModels: () => read(modelsPath),
		readAuth: () => read(authPath),
		readSettings: () => read(settingsPath),
		writeModels: (content) => Promise.resolve(writeLocalFile(modelsPath, content)),
		writeAuth: (content) => Promise.resolve(writeLocalFile(authPath, content)),
		writeSettings: (content) => {
			const linked = lstatSync(settingsPath, { throwIfNoEntry: false })?.isSymbolicLink();
			return Promise.resolve(writeLocalFile(linked ? realpathSync(settingsPath) : settingsPath, content));
		},
	};
}

export async function readDocument(files: ProviderFiles): Promise<ModelsDocument> {
	const source = await files.readModels();
	return source === undefined
		? parseModelsDocument(files.modelsPath, "", false)
		: parseModelsDocument(files.modelsPath, source);
}

/** The credential file, created empty rather than reported missing: it is optional. */
export async function readAuth(files: ProviderFiles): Promise<Record<string, unknown>> {
	return parseAuth(await files.readAuth());
}

/** pi's own settings; a missing file is an empty one, since pi writes it lazily. */
export async function readSettings(files: ProviderFiles): Promise<AgentSettingsDocument> {
	return parseAgentSettings(files.settingsPath, await files.readSettings());
}
