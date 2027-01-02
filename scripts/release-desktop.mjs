#!/usr/bin/env node
/**
 * Build a Linux deb, sign its update manifest, upload the three files to the
 * update server, and verify what the public endpoint now serves:
 *
 *   release/update/latest.json
 *   release/update/latest.json.sig
 *   release/update/pidesk-desktop_<version>_<arch>.deb
 *
 * Usage:
 *   node scripts/release-desktop.mjs [version] [--skip-build] [--skip-deploy]
 *     [--notes "text" | --notes-file <path>] [--changelog <path>]
 *     [--rpm <path>] [--win-installer <path>] [--win-arch x86_64]
 *     [--mac-tar <path> | --mac-app <path/to/PiDesk.app>] [--mac-arch aarch64]
 *     [--mac-x64-tar <path>] [--extra-asset <path> ...]
 *
 * Release notes are mandatory and default to the matching `## [<version>]` section in
 * CHANGELOG.md unless overridden via --notes or --notes-file.
 *
 * Set endpoint in src/shared/update-config.json (or PIDESK_UPDATE_ENDPOINT) to
 * the URL where latest.json will live; package URLs are resolved beside it (or
 * to the immutable tagged GitHub Release asset URL when hosting on GitHub).
 * The signing key is read from PIDESK_UPDATE_PRIVATE_KEY or
 * ~/.config/pidesk/update-signing-key. GitHub Releases endpoints deploy via `gh`;
 * custom static hosts deploy via SSH using PIDESK_DEPLOY_HOST and PIDESK_DEPLOY_DIR.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveReleaseNotes } from "./release-notes.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
process.chdir(root);

const argv = process.argv.slice(2);
const skipBuild = argv.includes("--skip-build");
const skipDeploy = argv.includes("--skip-deploy");
const valueFlags = new Set([
	"--notes",
	"--notes-file",
	"--changelog",
	"--rpm",
	"--win-installer",
	"--win-arch",
	"--mac-tar",
	"--mac-app",
	"--mac-arch",
	"--mac-x64-tar",
	"--android-apk",
	"--extra-asset",
]);
const flagValues = new Map();
const extraAssetArgs = [];
const positional = [];
for (let index = 0; index < argv.length; index++) {
	const arg = argv[index];
	if (valueFlags.has(arg)) {
		const value = argv[++index];
		if (value === undefined) throw new Error(`Missing value for ${arg}`);
		if (arg === "--extra-asset") extraAssetArgs.push(value);
		else flagValues.set(arg, value);
		continue;
	}
	if (!arg.startsWith("--")) positional.push(arg);
}
const notesArg = flagValues.get("--notes");
const notesFileArg = flagValues.get("--notes-file");
const changelogArg = flagValues.get("--changelog");
const rpmArg = flagValues.get("--rpm");
const winInstallerArg = flagValues.get("--win-installer");
const winArchArg = flagValues.get("--win-arch") || "x86_64";
const macTarArg = flagValues.get("--mac-tar");
const macAppArg = flagValues.get("--mac-app");
const macArchArg = flagValues.get("--mac-arch") || "aarch64";
const macX64TarArg = flagValues.get("--mac-x64-tar");
const androidApkArg = flagValues.get("--android-apk");
const DEPLOY_HOST = process.env.PIDESK_DEPLOY_HOST?.trim() || "";
const DEPLOY_DIR = process.env.PIDESK_DEPLOY_DIR?.trim() || "";
const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "StrictHostKeyChecking=accept-new"];

const CONF = "src-tauri/tauri.conf.json";
const CARGO = "src-tauri/Cargo.toml";
const LOCK = "src-tauri/Cargo.lock";
const PACKAGE = "package.json";
const PACKAGE_LOCK = "package-lock.json";
const CONFIG = "src/shared/update-config.json";
const configPath = join(root, CONFIG);
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const conf = JSON.parse(readFileSync(join(root, CONF), "utf8"));
const version = positional[0] ?? conf.version;
if (!SEMVER.test(version)) throw new Error(`Invalid version: ${version}`);

const releaseNotes = resolveReleaseNotes({
	version,
	notesArg,
	notesFileArg: notesFileArg ? resolve(root, notesFileArg) : undefined,
	changelogPath: changelogArg ? resolve(root, changelogArg) : join(root, "CHANGELOG.md"),
});

function replaceVersion(path, pattern, replacement) {
	const before = readFileSync(join(root, path), "utf8");
	const after = before.replace(pattern, replacement);
	if (before === after) throw new Error(`Could not update the version in ${path}`);
	writeFileSync(join(root, path), after);
}

if (version !== conf.version) {
	conf.version = version;
	writeFileSync(join(root, CONF), `${JSON.stringify(conf, null, "\t")}\n`);
	replaceVersion(CARGO, /(\[package\][\s\S]*?\nversion = )"[^"]+"/, `$1"${version}"`);
	if (existsSync(join(root, LOCK))) {
		replaceVersion(LOCK, /(name = "pidesk-tauri"\nversion = )"[^"]+"/, `$1"${version}"`);
	}
	const pkg = JSON.parse(readFileSync(join(root, PACKAGE), "utf8"));
	pkg.version = version;
	writeFileSync(join(root, PACKAGE), `${JSON.stringify(pkg, null, "\t")}\n`);
	if (existsSync(join(root, PACKAGE_LOCK))) {
		const lock = JSON.parse(readFileSync(join(root, PACKAGE_LOCK), "utf8"));
		lock.version = version;
		if (lock.packages?.[""]) lock.packages[""].version = version;
		writeFileSync(join(root, PACKAGE_LOCK), `${JSON.stringify(lock, null, "\t")}\n`);
	}
	const gradlePath = "mobile/app/build.gradle.kts";
	if (existsSync(join(root, gradlePath))) {
		replaceVersion(gradlePath, /(versionName = )"[^"]+"/, `$1"${version}"`);
		const gradleBefore = readFileSync(join(root, gradlePath), "utf8");
		const codeMatch = /versionCode = (\d+)/.exec(gradleBefore);
		if (codeMatch) {
			const nextCode = Number(codeMatch[1]) + 1;
			writeFileSync(join(root, gradlePath), gradleBefore.replace(/versionCode = \d+/, `versionCode = ${nextCode}`));
		}
	}
	console.log(`Bumped PiDesk version to ${version}`);
}

if (!skipBuild) {
	execFileSync("npm", ["run", "tauri:deb"], { cwd: root, stdio: "inherit" });
}

const arch = execFileSync("dpkg", ["--print-architecture"]).toString().trim();
const debName = `pidesk-desktop_${version}_${arch}.deb`;
const debPath = join(root, "release", debName);
if (!existsSync(debPath)) throw new Error(`Missing package: ${debPath} (build it without --skip-build)`);
const deb = readFileSync(debPath);
const archKey = arch === "amd64" ? "x86_64" : arch === "arm64" ? "aarch64" : arch;

const config = JSON.parse(readFileSync(configPath, "utf8"));
const endpoint = (process.env.PIDESK_UPDATE_ENDPOINT || config.endpoint || "").trim();
if (!endpoint) {
	throw new Error(
		`Set endpoint in ${CONFIG} (or PIDESK_UPDATE_ENDPOINT) to where latest.json will be hosted before releasing.`,
	);
}
if (!config.publicKey)
	throw new Error("Run npm run update:keygen before releasing (update-config.json has no publicKey)");
const parsedEndpoint = new URL(endpoint);
if (
	parsedEndpoint.protocol !== "https:" &&
	parsedEndpoint.hostname !== "localhost" &&
	parsedEndpoint.hostname !== "127.0.0.1"
) {
	throw new Error("The update endpoint must use HTTPS.");
}

const ghMatch =
	parsedEndpoint.hostname === "github.com"
		? /^\/([^/]+\/[^/]+)\/releases\/latest\/download\/[^/]+$/.exec(parsedEndpoint.pathname)
		: null;
const GITHUB_REPO = process.env.PIDESK_GITHUB_REPO?.trim() || ghMatch?.[1] || "";
const tag = `v${version}`;
// Pin asset downloads to the tagged GitHub Release so a subsequent release can
// never race an in-flight download, while latest.json stays at /latest/download/.
const assetBaseUrl = GITHUB_REPO
	? new URL(`https://github.com/${GITHUB_REPO}/releases/download/${tag}/`)
	: parsedEndpoint;

const assetUrl = new URL(debName, assetBaseUrl).href;
const assets = {
	[`linux-${archKey}`]: {
		url: assetUrl,
		sha256: createHash("sha256").update(deb).digest("hex"),
		size: statSync(debPath).size,
	},
};
const filesToUpload = [{ name: debName, source: debPath }];

const defaultRpmPath = join(root, "release", `pidesk-desktop-${version}-1.${archKey}.rpm`);
const rpmPath = rpmArg ? resolve(root, rpmArg) : existsSync(defaultRpmPath) ? defaultRpmPath : undefined;
if (rpmPath) {
	if (!existsSync(rpmPath)) throw new Error(`Missing RPM package: ${rpmPath}`);
	const rpmName = `pidesk-desktop-${version}-1.${archKey}.rpm`;
	const rpmBytes = readFileSync(rpmPath);
	assets[`linux-rpm-${archKey}`] = {
		url: new URL(rpmName, assetBaseUrl).href,
		sha256: createHash("sha256").update(rpmBytes).digest("hex"),
		size: statSync(rpmPath).size,
	};
	filesToUpload.push({ name: rpmName, source: rpmPath });
}

const defaultWinPath = join(root, "release", `PiDesk_${version}_x64-setup.exe`);
const winInstallerPath = winInstallerArg
	? resolve(root, winInstallerArg)
	: existsSync(defaultWinPath)
		? defaultWinPath
		: undefined;
if (winInstallerPath) {
	if (!existsSync(winInstallerPath)) throw new Error(`Missing Windows installer: ${winInstallerPath}`);
	const winName = `pidesk-desktop_${version}_${winArchArg}-setup.exe`;
	const winBytes = readFileSync(winInstallerPath);
	assets[`windows-${winArchArg}`] = {
		url: new URL(winName, assetBaseUrl).href,
		sha256: createHash("sha256").update(winBytes).digest("hex"),
		size: statSync(winInstallerPath).size,
	};
	filesToUpload.push({ name: winName, source: winInstallerPath });
}

const macName = `pidesk-desktop_${version}_darwin-${macArchArg}.app.tar.gz`;
let macTarPath = macTarArg ? resolve(root, macTarArg) : undefined;
if (!macTarPath && macAppArg) {
	const appPath = resolve(root, macAppArg);
	if (!existsSync(appPath)) throw new Error(`Missing macOS app bundle: ${appPath}`);
	macTarPath = join(root, "release", macName);
	execFileSync("tar", ["-czf", macTarPath, "-C", resolve(appPath, ".."), appPath.split("/").pop()], {
		cwd: root,
		stdio: "inherit",
	});
} else if (!macTarPath) {
	const defaultMacTar = join(root, "release", macName);
	if (existsSync(defaultMacTar)) macTarPath = defaultMacTar;
}
if (macTarPath) {
	if (!existsSync(macTarPath)) throw new Error(`Missing macOS archive: ${macTarPath}`);
	const macBytes = readFileSync(macTarPath);
	assets[`darwin-${macArchArg}`] = {
		url: new URL(macName, assetBaseUrl).href,
		sha256: createHash("sha256").update(macBytes).digest("hex"),
		size: statSync(macTarPath).size,
	};
	filesToUpload.push({ name: macName, source: macTarPath });
}

if (macX64TarArg) {
	const macX64Path = resolve(root, macX64TarArg);
	if (!existsSync(macX64Path)) throw new Error(`Missing macOS x86_64 archive: ${macX64Path}`);
	const macX64Name = `pidesk-desktop_${version}_darwin-x86_64.app.tar.gz`;
	const macX64Bytes = readFileSync(macX64Path);
	assets["darwin-x86_64"] = {
		url: new URL(macX64Name, assetBaseUrl).href,
		sha256: createHash("sha256").update(macX64Bytes).digest("hex"),
		size: statSync(macX64Path).size,
	};
	filesToUpload.push({ name: macX64Name, source: macX64Path });
}

const defaultApkPath = join(root, "release", `pidesk-mobile_${version}.apk`);
const androidApkPath = androidApkArg
	? resolve(root, androidApkArg)
	: existsSync(defaultApkPath)
		? defaultApkPath
		: undefined;
if (androidApkPath) {
	if (!existsSync(androidApkPath)) throw new Error(`Missing Android APK: ${androidApkPath}`);
	const apkName = `pidesk-mobile_${version}.apk`;
	const apkBytes = readFileSync(androidApkPath);
	assets["android-apk"] = {
		url: new URL(apkName, assetBaseUrl).href,
		sha256: createHash("sha256").update(apkBytes).digest("hex"),
		size: statSync(androidApkPath).size,
	};
	filesToUpload.push({ name: apkName, source: androidApkPath });
}

// Attach manual-install artifacts (such as .dmg and .msi) to the release
// without adding them to the auto-updater asset map in latest.json.
for (const extraArg of extraAssetArgs) {
	const extraPath = resolve(root, extraArg);
	if (!existsSync(extraPath)) throw new Error(`Missing extra release asset: ${extraPath}`);
	filesToUpload.push({ name: basename(extraPath), source: extraPath });
}

const manifest = {
	version,
	publishedAt: new Date().toISOString(),
	notes: releaseNotes,
	assets,
};
const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);

const keyPath =
	process.env.PIDESK_UPDATE_PRIVATE_KEY ||
	join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pidesk", "update-signing-key");
if (!existsSync(keyPath)) throw new Error(`Missing signing key: ${keyPath} (run npm run update:keygen)`);
const rawPrivate = Buffer.from(readFileSync(keyPath, "utf8").trim(), "base64");
if (rawPrivate.byteLength !== 32) throw new Error(`Invalid signing key: ${keyPath}`);
const privateKey = createPrivateKey({
	key: Buffer.concat([PKCS8_PREFIX, rawPrivate]),
	format: "der",
	type: "pkcs8",
});
const signature = sign(null, manifestBytes, privateKey).toString("base64");
const rawPublic = Buffer.from(config.publicKey, "base64");
if (rawPublic.byteLength !== 32) throw new Error("Invalid publicKey in update-config.json");
const publicKey = createPublicKey({
	key: Buffer.concat([SPKI_PREFIX, rawPublic]),
	format: "der",
	type: "spki",
});
if (!verify(null, manifestBytes, publicKey, Buffer.from(signature, "base64"))) {
	throw new Error("The signing key does not match publicKey in update-config.json");
}

const outDir = join(root, "release", "update");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
for (const item of filesToUpload) {
	const outPath = join(outDir, item.name);
	copyFileSync(item.source, outPath);
	chmodSync(outPath, 0o644);
}
writeFileSync(join(outDir, "latest.json"), manifestBytes);
writeFileSync(join(outDir, "latest.json.sig"), `${signature}\n`);
console.log(`\nRelease ${version} ready in release/update/`);

if (skipDeploy) {
	console.log(`Skipped deployment. Upload these files beside each other at ${assetUrl.replace(debName, "")}`);
	for (const item of filesToUpload) console.log(`- ${item.name}`);
	console.log("- latest.json");
	console.log("- latest.json.sig");
	process.exit(0);
}

function shellQuote(value) {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

function run(command, args) {
	execFileSync(command, args, { cwd: root, stdio: "inherit" });
}

const releaseAssets = [...filesToUpload.map((item) => item.name), "latest.json.sig", "latest.json"];

if (GITHUB_REPO && !DEPLOY_HOST) {
	const assetPaths = releaseAssets.map((file) => join(outDir, file));
	let exists = false;
	try {
		execFileSync("gh", ["release", "view", tag, "--repo", GITHUB_REPO], { cwd: root, stdio: "ignore" });
		exists = true;
	} catch {
		// Release does not exist yet; create it as a draft below.
	}
	if (exists) {
		run("gh", ["release", "upload", tag, ...assetPaths, "--clobber", "--repo", GITHUB_REPO]);
		run("gh", ["release", "edit", tag, "--draft=false", "--latest", "--notes", releaseNotes, "--repo", GITHUB_REPO]);
	} else {
		// Create as a draft with every asset attached, then flip to published so
		// clients polling /releases/latest/download/ never see a partial upload.
		run("gh", [
			"release",
			"create",
			tag,
			...assetPaths,
			"--draft",
			"--title",
			`PiDesk ${tag}`,
			"--notes",
			releaseNotes,
			"--repo",
			GITHUB_REPO,
		]);
		run("gh", ["release", "edit", tag, "--draft=false", "--latest", "--repo", GITHUB_REPO]);
	}
	console.log(`Published GitHub Release ${tag} to ${GITHUB_REPO}`);
} else {
	if (!DEPLOY_HOST || !DEPLOY_DIR) {
		throw new Error("Set PIDESK_DEPLOY_HOST and PIDESK_DEPLOY_DIR before deploying (or pass --skip-deploy).");
	}
	// Upload the packages first and the manifest last, each through a temp file and
	// rename, so a client polling the feed never sees a manifest whose package is
	// missing or half-written. Old packages stay beside it for rollback.
	run("ssh", [...SSH_OPTS, DEPLOY_HOST, `mkdir -p ${shellQuote(DEPLOY_DIR)}`]);
	for (const file of releaseAssets) {
		const remoteTemp = `${DEPLOY_DIR}/.${file}.uploading`;
		const remoteFinal = `${DEPLOY_DIR}/${file}`;
		run("scp", [...SSH_OPTS, "-q", join(outDir, file), `${DEPLOY_HOST}:${remoteTemp}`]);
		run("ssh", [
			...SSH_OPTS,
			DEPLOY_HOST,
			`chmod 644 ${shellQuote(remoteTemp)} && mv -f ${shellQuote(remoteTemp)} ${shellQuote(remoteFinal)}`,
		]);
		console.log(`Uploaded ${file}`);
	}
}

// Read the feed back from the public URL and check its signature, version and
// package hashes. This catches a stale cache, wrong server directory or a file
// uploaded out of order before anyone else sees it.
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

const bust = () => `?t=${Date.now()}`;
const publishedManifest = await fetchBytes(`${endpoint}${bust()}`);
const publishedSignature = (await fetchBytes(`${endpoint}.sig${bust()}`)).toString("utf8").trim();
if (!verify(null, publishedManifest, publicKey, Buffer.from(publishedSignature, "base64"))) {
	throw new Error("Published manifest signature does not match the local signing key");
}
const published = JSON.parse(publishedManifest.toString("utf8"));
if (published.version !== version) {
	throw new Error("Published manifest version does not match this release (cache or upload mismatch)");
}
if (published.notes !== releaseNotes) {
	throw new Error("Published manifest release notes do not match this release");
}
for (const [assetKey, expectedAsset] of Object.entries(manifest.assets)) {
	const publishedAsset = published.assets?.[assetKey];
	if (publishedAsset?.sha256 !== expectedAsset.sha256 || publishedAsset?.size !== expectedAsset.size) {
		throw new Error(`Published manifest asset ${assetKey} does not match this release`);
	}
	const publishedFile = await fetchBytes(publishedAsset.url);
	if (createHash("sha256").update(publishedFile).digest("hex") !== publishedAsset.sha256) {
		throw new Error(`Published package checksum for ${assetKey} does not match the signed manifest`);
	}
}
console.log(`Published and verified ${version} (${Object.keys(manifest.assets).join(", ")}) at ${endpoint}`);
