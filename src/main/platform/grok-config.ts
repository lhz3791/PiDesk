import { homedir } from "node:os";
import { join } from "node:path";

export function grokHomeDir(): string {
	const home = process.env.GROK_HOME?.trim();
	return home || join(homedir(), ".grok");
}

export function grokConfigPath(): string {
	return process.env.GROK_CONFIG_PATH?.trim() || join(grokHomeDir(), "config.toml");
}
