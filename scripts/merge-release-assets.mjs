#!/usr/bin/env node
/**
 * Merge newly built platform assets (such as macOS Apple Silicon / Intel
 * tarballs and DMGs) into an existing GitHub Release and re-sign latest.json
 * without losing previously published platforms or release notes.
 *
 * Usage:
 *   node scripts/merge-release-assets.mjs [vX.Y.Z | X.Y.Z]
 *     [--mac-tar <path>] [--mac-arch aarch64]
 *     [--mac-x64-tar <path>] [--android-apk <path>]
 *     [--extra-asset <path> ...]
 *     [--manifest <path>] [--signature <path>] [--skip-deploy]
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validateReleaseNotes } from "./release-notes.mjs";

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const VALUE_FLAGS = new Set([
	"--mac-tar",
	"--mac-arch",
	"--mac-x64-tar",
	"--android-apk",
	"--extra-asset",
	"--manifest",
	"--signature",
	"--config",
	"--out-dir",
]);

export function normalizeTagAndVersion(raw) {
	const trimmed = String(raw ?? "").trim();
	const version = trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
	if (!SEMVER.test(version)) throw new Error(`Invalid version or tag: ${raw}`);
	return { tag: `v${version}`, version };
}

export function parseMergeArgs(argv) {
	const flags = new Map();
	const extraAssets = [];
	const positional = [];
	let skipDeploy = false;

	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--skip-deploy") {
			skipDeploy = true;
			continue;
		}
		if (VALUE_FLAGS.has(arg)) {
			const value = argv[++index];
			if (value === undefined) throw new Error(`Missing value for ${arg}`);
			if (arg === "--extra-asset") extraAssets.push(value);
			else flags.set(arg, value);
			continue;
		}
		if (!arg.startsWith("--")) positional.push(arg);
		else throw new Error(`Unknown flag: ${arg}`);
	}

	return {
		tagArg: positional[0],
		macTar: flags.get("--mac-tar"),
		macArch: flags.get("--mac-arch") || "aarch64",
		macX64Tar: flags.get("--mac-x64-tar"),
		androidApk: flags.get("--android-apk"),
		manifestPath: flags.get("--manifest"),
		signaturePath: flags.get("--signature"),
		configPath: flags.get("--config"),
		outDir: flags.get("--out-dir"),
		extraAssets,
		skipDeploy,
	};
}

export function createPublicKeyFromRaw(publicKeyBase64) {
	const rawPublic = Buffer.from(String(publicKeyBase64 ?? "").trim(), "base64");
	if (rawPublic.byteLength !== 32) throw new Error("Invalid Ed25519 public key length");
	return createPublicKey({
		key: Buffer.concat([SPKI_PREFIX, rawPublic]),
		format: "der",
		type: "spki",
	});
}

export function verifyManifestBytes(manifestBytes, signatureBase64, publicKeyBase64) {
	const publicKey = createPublicKeyFromRaw(publicKeyBase64);
	return verify(
		null,
		Buffer.from(manifestBytes),
		publicKey,
		Buffer.from(String(signatureBase64 ?? "").trim(), "base64"),
	);
}

export function signManifestBytes(manifestBytes, rawPrivateKeyBase64, publicKeyBase64) {
	const rawPrivate = Buffer.from(String(rawPrivateKeyBase64 ?? "").trim(), "base64");
	if (rawPrivate.byteLength !== 32) throw new Error("Invalid Ed25519 private key length");
	const privateKey = createPrivateKey({
		key: Buffer.concat([PKCS8_PREFIX, rawPrivate]),
		format: "der",
		type: "pkcs8",
	});
	const signature = sign(null, Buffer.from(manifestBytes), privateKey).toString("base64");
	if (!verifyManifestBytes(manifestBytes, signature, publicKeyBase64)) {
		throw new Error("The signing key does not match publicKey in update-config.json");
	}
	return signature;
}

export function mergeReleaseManifest({
	existingManifestBytes,
	existingSignatureBase64,
	publicKeyBase64,
	expectedVersion,
	newAssets,
}) {
	if (!verifyManifestBytes(existingManifestBytes, existingSignatureBase64, publicKeyBase64)) {
		throw new Error("Existing release manifest signature verification failed");
	}
	const existing = JSON.parse(Buffer.from(existingManifestBytes).toString("utf8"));
	if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
		throw new Error("Existing release manifest is not a JSON object");
	}
	if (existing.version !== expectedVersion) {
		throw new Error(
			`Existing release manifest version (${existing.version}) does not match target version (${expectedVersion})`,
		);
	}
	if (!existing.assets || typeof existing.assets !== "object" || Array.isArray(existing.assets)) {
		throw new Error("Existing release manifest is missing an assets map");
	}
	const notes = validateReleaseNotes(existing.notes, expectedVersion);

	const merged = {
		version: existing.version,
		publishedAt: existing.publishedAt || new Date().toISOString(),
		notes,
		assets: {
			...existing.assets,
			...newAssets,
		},
	};
	return {
		manifest: merged,
		bytes: Buffer.from(`${JSON.stringify(merged, null, 2)}\n`),
	};
}

function buildAssetEntry(filePath, assetName, assetBaseUrl) {
	if (!existsSync(filePath)) throw new Error(`Missing release asset: ${filePath}`);
	const bytes = readFileSync(filePath);
	return {
		name: assetName,
		source: filePath,
		entry: {
			url: new URL(assetName, assetBaseUrl).href,
			sha256: createHash("sha256").update(bytes).digest("hex"),
			size: statSync(filePath).size,
		},
	};
}

async function fetchBytes(url, retries = 5) {
	let lastError;
	for (let attempt = 1; attempt <= retries; attempt++) {
		try {
			const response = await fetch(url, { headers: { "cache-control": "no-cache" } });
			if (response.ok) return Buffer.from(await response.arrayBuffer());
			lastError = new Error(`GET ${url} returned HTTP ${response.status}`);
		} catch (error) {
			lastError = error;
		}
		if (attempt < retries) await new Promise((resolveDelay) => setTimeout(resolveDelay, 2000));
	}
	throw lastError;
}

export async function runMergeReleaseAssets(argv = process.argv.slice(2)) {
	const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
	process.chdir(root);

	const options = parseMergeArgs(argv);
	const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
	const { tag, version } = normalizeTagAndVersion(options.tagArg ?? conf.version);

	const configPath = options.configPath
		? resolve(root, options.configPath)
		: join(root, "src/shared/update-config.json");
	const config = JSON.parse(readFileSync(configPath, "utf8"));
	const endpoint = (process.env.PIDESK_UPDATE_ENDPOINT || config.endpoint || "").trim();
	if (!endpoint) throw new Error("Missing update endpoint in src/shared/update-config.json");
	if (!config.publicKey) throw new Error("Missing publicKey in src/shared/update-config.json");

	const parsedEndpoint = new URL(endpoint);
	const ghMatch =
		parsedEndpoint.hostname === "github.com"
			? /^\/([^/]+\/[^/]+)\/releases\/latest\/download\/[^/]+$/.exec(parsedEndpoint.pathname)
			: null;
	const githubRepo = process.env.PIDESK_GITHUB_REPO?.trim() || ghMatch?.[1] || "";
	if (!githubRepo) {
		throw new Error("merge-release-assets requires a GitHub Releases endpoint or PIDESK_GITHUB_REPO");
	}

	const assetBaseUrl = new URL(`https://github.com/${githubRepo}/releases/download/${tag}/`);
	const newAssets = {};
	const filesToUpload = [];

	if (options.macTar) {
		const macName = `pidesk-desktop_${version}_darwin-${options.macArch}.app.tar.gz`;
		const built = buildAssetEntry(resolve(root, options.macTar), macName, assetBaseUrl);
		newAssets[`darwin-${options.macArch}`] = built.entry;
		filesToUpload.push({ name: built.name, source: built.source });
	}
	if (options.macX64Tar) {
		const macX64Name = `pidesk-desktop_${version}_darwin-x86_64.app.tar.gz`;
		const built = buildAssetEntry(resolve(root, options.macX64Tar), macX64Name, assetBaseUrl);
		newAssets["darwin-x86_64"] = built.entry;
		filesToUpload.push({ name: built.name, source: built.source });
	}
	if (options.androidApk) {
		const apkName = `pidesk-mobile_${version}.apk`;
		const built = buildAssetEntry(resolve(root, options.androidApk), apkName, assetBaseUrl);
		newAssets["android-apk"] = built.entry;
		filesToUpload.push({ name: built.name, source: built.source });
	}
	for (const extraArg of options.extraAssets) {
		const extraPath = resolve(root, extraArg);
		if (!existsSync(extraPath)) throw new Error(`Missing extra release asset: ${extraPath}`);
		filesToUpload.push({ name: basename(extraPath), source: extraPath });
	}
	if (filesToUpload.length === 0) {
		throw new Error("No release assets supplied to merge");
	}

	let tempDir;
	let existingManifestBytes;
	let existingSignatureBase64;
	try {
		if (options.manifestPath && options.signaturePath) {
			existingManifestBytes = readFileSync(resolve(root, options.manifestPath));
			existingSignatureBase64 = readFileSync(resolve(root, options.signaturePath), "utf8").trim();
		} else {
			tempDir = mkdtempSync(join(tmpdir(), "pidesk-merge-"));
			execFileSync(
				"gh",
				[
					"release",
					"download",
					tag,
					"--pattern",
					"latest.json",
					"--pattern",
					"latest.json.sig",
					"--dir",
					tempDir,
					"--clobber",
					"--repo",
					githubRepo,
				],
				{ cwd: root, stdio: "inherit" },
			);
			existingManifestBytes = readFileSync(join(tempDir, "latest.json"));
			existingSignatureBase64 = readFileSync(join(tempDir, "latest.json.sig"), "utf8").trim();
		}
	} finally {
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
	}

	const { manifest, bytes: manifestBytes } = mergeReleaseManifest({
		existingManifestBytes,
		existingSignatureBase64,
		publicKeyBase64: config.publicKey,
		expectedVersion: version,
		newAssets,
	});

	const keyPath =
		process.env.PIDESK_UPDATE_PRIVATE_KEY ||
		join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pidesk", "update-signing-key");
	if (!existsSync(keyPath)) throw new Error(`Missing signing key: ${keyPath} (run npm run update:keygen)`);
	const signature = signManifestBytes(manifestBytes, readFileSync(keyPath, "utf8"), config.publicKey);

	const outDir = options.outDir ? resolve(root, options.outDir) : join(root, "release", "update-merge");
	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });
	for (const item of filesToUpload) {
		const outPath = join(outDir, item.name);
		copyFileSync(item.source, outPath);
		chmodSync(outPath, 0o644);
	}
	writeFileSync(join(outDir, "latest.json"), manifestBytes);
	writeFileSync(join(outDir, "latest.json.sig"), `${signature}\n`);
	console.log(`Merged release ${tag} assets (${Object.keys(newAssets).join(", ")}) in release/update-merge/`);

	if (options.skipDeploy) return manifest;

	// Upload binary artifacts before replacing latest.json so polling clients
	// never observe a signed manifest whose package is not yet downloadable.
	const binaryPaths = filesToUpload.map((item) => join(outDir, item.name));
	execFileSync("gh", ["release", "upload", tag, ...binaryPaths, "--clobber", "--repo", githubRepo], {
		cwd: root,
		stdio: "inherit",
	});
	execFileSync(
		"gh",
		[
			"release",
			"upload",
			tag,
			join(outDir, "latest.json.sig"),
			join(outDir, "latest.json"),
			"--clobber",
			"--repo",
			githubRepo,
		],
		{ cwd: root, stdio: "inherit" },
	);

	// Verify against the immutable tagged release URL so backfilling an older
	// tag stays race-safe even if a newer release became /latest mid-build.
	const bust = () => `?t=${Date.now()}`;
	const taggedManifestUrl = new URL("latest.json", assetBaseUrl).href;
	const taggedSigUrl = new URL("latest.json.sig", assetBaseUrl).href;
	const publishedManifest = await fetchBytes(`${taggedManifestUrl}${bust()}`);
	const publishedSignature = (await fetchBytes(`${taggedSigUrl}${bust()}`)).toString("utf8").trim();
	if (!verifyManifestBytes(publishedManifest, publishedSignature, config.publicKey)) {
		throw new Error(`Published manifest signature for ${tag} does not match the local signing key`);
	}
	const published = JSON.parse(publishedManifest.toString("utf8"));
	if (published.version !== version) {
		throw new Error(`Published manifest version (${published.version}) does not match ${version}`);
	}
	if (published.notes !== manifest.notes) {
		throw new Error("Published manifest release notes do not match merged release");
	}
	for (const [assetKey, expectedAsset] of Object.entries(manifest.assets)) {
		const publishedAsset = published.assets?.[assetKey];
		if (publishedAsset?.sha256 !== expectedAsset.sha256 || publishedAsset?.size !== expectedAsset.size) {
			throw new Error(`Published manifest asset ${assetKey} does not match merged release`);
		}
	}
	for (const [assetKey, expectedAsset] of Object.entries(newAssets)) {
		const downloaded = await fetchBytes(expectedAsset.url);
		if (createHash("sha256").update(downloaded).digest("hex") !== expectedAsset.sha256) {
			throw new Error(`Published package checksum for ${assetKey} does not match the signed manifest`);
		}
	}
	console.log(`Backfilled and verified ${tag} (${Object.keys(manifest.assets).join(", ")})`);
	return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await runMergeReleaseAssets();
}
