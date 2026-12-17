#!/usr/bin/env node
/**
 * Generate the Ed25519 key pair used to sign PiDesk release manifests.
 *
 * The private key stays outside the repository (default:
 * ~/.config/pidesk/update-signing-key). Only the public key is written into
 * src/shared/update-config.json, where the app and the release script read it.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const configPath = join(root, "src/shared/update-config.json");
const keyPath =
	process.env.PIDESK_UPDATE_PRIVATE_KEY ||
	join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pidesk", "update-signing-key");
const force = process.argv.includes("--force");
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function publicKeyFor(rawPrivate) {
	const key = createPrivateKey({
		key: Buffer.concat([PKCS8_PREFIX, rawPrivate]),
		format: "der",
		type: "pkcs8",
	});
	const spki = createPublicKey(key).export({ format: "der", type: "spki" });
	return Buffer.from(spki).subarray(-32);
}

let rawPrivate;
if (existsSync(keyPath) && !force) {
	rawPrivate = Buffer.from(readFileSync(keyPath, "utf8").trim(), "base64");
	if (rawPrivate.byteLength !== 32) throw new Error(`Invalid private key at ${keyPath}`);
	console.log(`Using existing signing key: ${keyPath}`);
} else {
	const pair = generateKeyPairSync("ed25519");
	const pkcs8 = pair.privateKey.export({ format: "der", type: "pkcs8" });
	rawPrivate = Buffer.from(pkcs8).subarray(-32);
	mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
	writeFileSync(keyPath, `${rawPrivate.toString("base64")}\n`, { mode: 0o600 });
	chmodSync(keyPath, 0o600);
	console.log(`Wrote signing key: ${keyPath}`);
}

const rawPublic = publicKeyFor(rawPrivate);
const config = JSON.parse(readFileSync(configPath, "utf8"));
config.publicKey = rawPublic.toString("base64");
writeFileSync(configPath, `${JSON.stringify(config, null, "\t")}\n`);
console.log(`Public key written to ${configPath}`);
console.log(`Public key: ${config.publicKey}`);
console.log("Back up the private key; losing it means publishing a new public key in an app build.");
