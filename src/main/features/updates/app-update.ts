/**
 * Self-update of the PiDesk desktop shell.
 *
 * The app reads a small JSON manifest from a static HTTPS feed, verifies a
 * detached Ed25519 signature over its exact bytes, then downloads the matching
 * platform package and checks both its size and SHA-256. The manifest is the
 * only place a URL or version comes from; the renderer never supplies either.
 * Installation is separate because Tauri does the privileged dpkg call in Rust.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import updateConfig from "@shared/update-config.json";
import type { AppUpdateCheckResult } from "@shared/protocol/types";

const execFileAsync = promisify(execFile);

const MANIFEST_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_SIGNATURE_BYTES = 16 * 1024;
const MAX_UPDATE_BYTES = 512 * 1024 * 1024;
const MAX_INSTALL_OUTPUT_BYTES = 4 * 1024 * 1024;

/** DER prefixes that wrap a raw 32-byte Ed25519 key for Node's crypto module. */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface AppUpdateAsset {
	url: string;
	sha256: string;
	size: number;
}

export interface AppUpdateManifest {
	version: string;
	notes?: string;
	publishedAt?: string;
	assets: Record<string, AppUpdateAsset>;
}

interface UpdateConfig {
	endpoint: string;
	publicKey: string;
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function loadConfig(): UpdateConfig {
	return {
		endpoint: process.env.PIDESK_UPDATE_ENDPOINT?.trim() || String(updateConfig.endpoint ?? "").trim(),
		publicKey: String(updateConfig.publicKey ?? "").trim(),
	};
}

export type LinuxPackageFormat = "deb" | "rpm";

let cachedLinuxFormat: LinuxPackageFormat | undefined;

/** Detects whether this Linux host installed PiDesk via RPM or Debian packages. */
export function detectLinuxPackageFormat(): LinuxPackageFormat {
	const override = process.env.PIDESK_LINUX_PACKAGE_FORMAT?.trim().toLowerCase();
	if (override === "rpm" || override === "deb") return override;
	if (cachedLinuxFormat) return cachedLinuxFormat;
	if (process.platform !== "linux") return "deb";
	const hasPackage = (cmd: string, args: string[]): boolean => {
		try {
			execFileSync(cmd, args, { stdio: "ignore", timeout: 5_000 });
			return true;
		} catch {
			return false;
		}
	};
	if (hasPackage("rpm", ["-q", "pidesk-desktop"])) {
		cachedLinuxFormat = "rpm";
	} else if (hasPackage("dpkg-query", ["-W", "pidesk-desktop"])) {
		cachedLinuxFormat = "deb";
	} else if (
		(existsSync("/usr/bin/rpm") || existsSync("/bin/rpm")) &&
		!existsSync("/usr/bin/dpkg") &&
		!existsSync("/bin/dpkg")
	) {
		cachedLinuxFormat = "rpm";
	} else {
		cachedLinuxFormat = "deb";
	}
	return cachedLinuxFormat;
}

/** The manifest asset key for this machine (Linux deb/rpm, Windows, macOS). */
export function updateAssetKey(
	platform: string,
	arch: string,
	linuxFormat: LinuxPackageFormat = "deb",
): string | undefined {
	const architecture = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : arch === "ia32" ? "x86" : arch;
	if (platform === "linux") return linuxFormat === "rpm" ? `linux-rpm-${architecture}` : `linux-${architecture}`;
	if (platform === "win32") return `windows-${architecture}`;
	if (platform === "darwin") return `darwin-${architecture}`;
	return undefined;
}

function packageExtension(platform: string, linuxFormat: LinuxPackageFormat): string {
	if (platform === "win32") return "exe";
	if (platform === "darwin") return "app.tar.gz";
	return linuxFormat === "rpm" ? "rpm" : "deb";
}

export function manifestSignatureUrl(endpoint: string): string {
	const url = new URL(endpoint);
	url.pathname = `${url.pathname}.sig`;
	return url.href;
}

export function verifyManifestSignature(
	manifestBytes: Uint8Array,
	signatureText: string,
	publicKeyBase64: string,
): boolean {
	try {
		const rawKey = Buffer.from(publicKeyBase64, "base64");
		if (rawKey.byteLength !== 32) return false;
		const key = createPublicKey({
			key: Buffer.concat([SPKI_PREFIX, rawKey]),
			format: "der",
			type: "spki",
		});
		const signature = Buffer.from(signatureText.trim(), "base64");
		if (signature.byteLength !== 64) return false;
		return verify(null, Buffer.from(manifestBytes), key, signature);
	} catch {
		return false;
	}
}

function parseAsset(value: unknown): AppUpdateAsset {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Malformed update manifest");
	const asset = value as Record<string, unknown>;
	if (typeof asset.url !== "string" || !asset.url.trim()) throw new Error("Malformed update manifest");
	if (typeof asset.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(asset.sha256)) {
		throw new Error("Malformed update manifest");
	}
	if (typeof asset.size !== "number" || !Number.isInteger(asset.size) || asset.size <= 0) {
		throw new Error("Malformed update manifest");
	}
	if (asset.size > MAX_UPDATE_BYTES) throw new Error("Update package is too large");
	return { url: asset.url.trim(), sha256: asset.sha256.toLowerCase(), size: asset.size };
}

export function parseManifest(bytes: Uint8Array): AppUpdateManifest {
	let raw: unknown;
	try {
		raw = JSON.parse(Buffer.from(bytes).toString("utf8"));
	} catch {
		throw new Error("Malformed update manifest");
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Malformed update manifest");
	const record = raw as Record<string, unknown>;
	if (typeof record.version !== "string" || !SEMVER.test(record.version.trim())) {
		throw new Error("Malformed update manifest");
	}
	if (!record.assets || typeof record.assets !== "object" || Array.isArray(record.assets)) {
		throw new Error("Malformed update manifest");
	}
	const assets: Record<string, AppUpdateAsset> = {};
	for (const [key, value] of Object.entries(record.assets as Record<string, unknown>)) {
		assets[key] = parseAsset(value);
	}
	const manifest: AppUpdateManifest = { version: record.version.trim(), assets };
	if (typeof record.notes === "string" && record.notes.trim()) manifest.notes = record.notes.trim();
	if (typeof record.publishedAt === "string" && record.publishedAt.trim())
		manifest.publishedAt = record.publishedAt.trim();
	return manifest;
}

/** Semantic-version order, with a prerelease sorting before its release. */
export function compareVersions(left: string, right: string): number {
	const a = SEMVER.exec(left.trim());
	const b = SEMVER.exec(right.trim());
	if (!a || !b) throw new Error("Invalid version in update metadata");
	for (let index = 1; index <= 3; index++) {
		const difference = Number(a[index]) - Number(b[index]);
		if (difference !== 0) return difference < 0 ? -1 : 1;
	}
	const aPre = a[4];
	const bPre = b[4];
	if (!aPre && !bPre) return 0;
	if (!aPre) return 1;
	if (!bPre) return -1;
	const aParts = aPre.split(".");
	const bParts = bPre.split(".");
	for (let index = 0; index < Math.max(aParts.length, bParts.length); index++) {
		const leftPart = aParts[index];
		const rightPart = bParts[index];
		if (leftPart === undefined) return -1;
		if (rightPart === undefined) return 1;
		if (leftPart === rightPart) continue;
		const leftNumeric = /^\d+$/.test(leftPart);
		const rightNumeric = /^\d+$/.test(rightPart);
		if (leftNumeric && rightNumeric) return Number(leftPart) < Number(rightPart) ? -1 : 1;
		if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
		return leftPart < rightPart ? -1 : 1;
	}
	return 0;
}

function allowedUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		if (parsed.protocol === "https:") return true;
		return parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
	} catch {
		return false;
	}
}

async function fetchChecked(url: string, init: RequestInit): Promise<Response> {
	try {
		return await fetch(url, init);
	} catch (error) {
		const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
		const base = error instanceof Error ? error.message : String(error);
		throw new Error(cause && base === "fetch failed" ? `${base}: ${cause}` : base, { cause: error });
	}
}

export async function fetchBytes(url: string, timeoutMs: number, maxBytes: number): Promise<Uint8Array> {
	if (!allowedUrl(url)) throw new Error(`Update source must use HTTPS: ${url}`);
	const response = await fetchChecked(url, {
		headers: { "cache-control": "no-cache" },
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!response.ok) throw new Error(`Update server returned HTTP ${response.status}`);
	const length = Number(response.headers.get("content-length") ?? "");
	if (Number.isFinite(length) && length > maxBytes) throw new Error("Update response is too large");
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength > maxBytes) throw new Error("Update response is too large");
	return bytes;
}

async function fetchVerifiedManifest(config: UpdateConfig): Promise<AppUpdateManifest> {
	const [manifestBytes, signatureBytes] = await Promise.all([
		fetchBytes(config.endpoint, MANIFEST_TIMEOUT_MS, MAX_MANIFEST_BYTES),
		fetchBytes(manifestSignatureUrl(config.endpoint), MANIFEST_TIMEOUT_MS, MAX_SIGNATURE_BYTES),
	]);
	const signatureText = Buffer.from(signatureBytes).toString("utf8");
	if (!verifyManifestSignature(manifestBytes, signatureText, config.publicKey)) {
		throw new Error("Update manifest signature is invalid");
	}
	return parseManifest(manifestBytes);
}

function configuredForUpdates(config: UpdateConfig): boolean {
	return Boolean(config.endpoint && config.publicKey);
}

export async function checkAppUpdate(currentVersion: string): Promise<AppUpdateCheckResult> {
	const config = loadConfig();
	if (!configuredForUpdates(config)) return { status: "unconfigured", current: currentVersion };
	const linuxFormat = process.platform === "linux" ? detectLinuxPackageFormat() : "deb";
	const key = updateAssetKey(process.platform, process.arch, linuxFormat);
	if (!key) return { status: "unsupported", current: currentVersion };
	const manifest = await fetchVerifiedManifest(config);
	const asset = manifest.assets[key];
	if (!asset) return { status: "unsupported", current: currentVersion, latest: manifest.version };
	if (compareVersions(manifest.version, currentVersion) <= 0) {
		return { status: "up-to-date", current: currentVersion, latest: manifest.version };
	}
	return {
		status: "available",
		current: currentVersion,
		latest: manifest.version,
		...(manifest.notes ? { notes: manifest.notes } : {}),
		...(manifest.publishedAt ? { publishedAt: manifest.publishedAt } : {}),
		size: asset.size,
	};
}

function safeVersion(version: string): string {
	return version.replace(/[^0-9A-Za-z.+-]/g, "_");
}

async function cleanUpdateCache(cacheDir: string, keep?: string): Promise<void> {
	try {
		for (const name of await readdir(cacheDir)) {
			if (name === keep) continue;
			if (!/^pidesk-desktop-.*\.(deb|rpm|exe|tar\.gz)(\.\d+\.tmp)?$/.test(name)) continue;
			await rm(join(cacheDir, name), { force: true });
		}
	} catch {
		// A missing cache directory is created by the caller; cleanup is best effort.
	}
}

/** Downloads and verifies the newest package, returning its absolute path. */
export async function downloadAppUpdate(
	currentVersion: string,
	cacheDir: string,
): Promise<{ path: string; version: string }> {
	const config = loadConfig();
	if (!configuredForUpdates(config)) throw new Error("Update source is not configured");
	const linuxFormat = process.platform === "linux" ? detectLinuxPackageFormat() : "deb";
	const key = updateAssetKey(process.platform, process.arch, linuxFormat);
	if (!key) throw new Error("In-app updates are not supported on this platform");
	const manifest = await fetchVerifiedManifest(config);
	const asset = manifest.assets[key];
	if (!asset) throw new Error("This release has no package for this platform");
	if (compareVersions(manifest.version, currentVersion) <= 0) throw new Error("PiDesk is already up to date");
	const assetUrl = new URL(asset.url, config.endpoint).href;
	if (!allowedUrl(assetUrl)) throw new Error("Update package must use HTTPS");

	await mkdir(cacheDir, { recursive: true, mode: 0o700 });
	const filename = `pidesk-desktop-${safeVersion(manifest.version)}-${key}.${packageExtension(process.platform, linuxFormat)}`;
	const finalPath = join(cacheDir, filename);
	await cleanUpdateCache(cacheDir, filename);
	const temporary = `${finalPath}.${process.pid}.tmp`;

	const response = await fetchChecked(assetUrl, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
	if (!response.ok) throw new Error(`Update server returned HTTP ${response.status}`);
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Update download was empty");
	const handle = await open(temporary, "w", 0o600);
	const hash = createHash("sha256");
	let total = 0;
	let failed: unknown;
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			total += chunk.value.byteLength;
			if (total > asset.size || total > MAX_UPDATE_BYTES) throw new Error("Update package is larger than expected");
			hash.update(chunk.value);
			await handle.write(chunk.value);
		}
	} catch (error) {
		failed = error;
	} finally {
		await handle.close();
	}
	if (failed) {
		await rm(temporary, { force: true });
		throw failed;
	}
	if (total !== asset.size) {
		await rm(temporary, { force: true });
		throw new Error("Update package size does not match the manifest");
	}
	if (hash.digest("hex") !== asset.sha256) {
		await rm(temporary, { force: true });
		throw new Error("Update package checksum does not match the manifest");
	}
	await rename(temporary, finalPath);
	return { path: resolve(finalPath), version: manifest.version };
}

/** Installs a downloaded deb with pkexec and dpkg; the Tauri host does the same in Rust. */
export async function installDebPackage(path: string): Promise<void> {
	if (process.platform !== "linux") throw new Error("In-app updates are only supported on Linux");
	const pkexec = "/usr/bin/pkexec";
	const dpkg = "/usr/bin/dpkg";
	try {
		await execFileAsync(pkexec, [dpkg, "-i", path], {
			timeout: INSTALL_TIMEOUT_MS,
			maxBuffer: MAX_INSTALL_OUTPUT_BYTES,
			env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" },
		});
	} catch (error) {
		const failure = error as { stdout?: string; stderr?: string; message?: string };
		const output = [failure.stderr, failure.stdout].filter(Boolean).join("\n").trim();
		throw new Error(output || failure.message || "Could not install the update package", { cause: error });
	}
}
