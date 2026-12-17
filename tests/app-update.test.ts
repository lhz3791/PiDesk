/**
 * PiDesk's own update feed.
 *
 * The release manifest is the one document that decides which package gets
 * installed with root privileges, so its signature, checksum and per-platform
 * selection are pinned here without touching the network or dpkg.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
	compareVersions,
	manifestSignatureUrl,
	parseManifest,
	updateAssetKey,
	verifyManifestSignature,
} from "../src/main/features/updates/app-update";

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function keys() {
	const pair = generateKeyPairSync("ed25519");
	const rawPrivate = Buffer.from(pair.privateKey.export({ format: "der", type: "pkcs8" })).subarray(-32);
	const rawPublic = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" })).subarray(-32);
	const privateKey = createPrivateKey({
		key: Buffer.concat([PKCS8_PREFIX, rawPrivate]),
		format: "der",
		type: "pkcs8",
	});
	const publicKey = createPublicKey({
		key: Buffer.concat([SPKI_PREFIX, rawPublic]),
		format: "der",
		type: "spki",
	});
	return {
		privateKey,
		publicKeyBase64: rawPublic.toString("base64"),
		sign(bytes: Uint8Array): string {
			return sign(null, Buffer.from(bytes), privateKey).toString("base64");
		},
		publicKey,
	};
}

const manifest = {
	version: "0.3.9",
	notes: "Fix the updater",
	assets: {
		"linux-x86_64": {
			url: "https://example.com/pidesk/pidesk-desktop_0.3.9_amd64.deb",
			sha256: "a".repeat(64),
			size: 1234,
		},
	},
};

function manifestBytes(value: unknown = manifest): Uint8Array {
	return Buffer.from(JSON.stringify(value));
}

describe("update manifest signature", () => {
	it("accepts the signed bytes and rejects a modified manifest", () => {
		const pair = keys();
		const bytes = manifestBytes();
		const signature = pair.sign(bytes);
		expect(verifyManifestSignature(bytes, signature, pair.publicKeyBase64)).toBe(true);
		const tampered = manifestBytes({ ...manifest, version: "0.3.10" });
		expect(verifyManifestSignature(tampered, signature, pair.publicKeyBase64)).toBe(false);
	});

	it("rejects a signature from another key and malformed keys", () => {
		const signer = keys();
		const other = keys();
		const bytes = manifestBytes();
		expect(verifyManifestSignature(bytes, signer.sign(bytes), other.publicKeyBase64)).toBe(false);
		expect(verifyManifestSignature(bytes, signer.sign(bytes), "not-a-key")).toBe(false);
	});

	it("asks for the detached signature beside the manifest", () => {
		expect(manifestSignatureUrl("https://example.com/pidesk/latest.json")).toBe(
			"https://example.com/pidesk/latest.json.sig",
		);
	});
});

describe("update manifest parsing", () => {
	it("reads the package entry and optional notes", () => {
		const parsed = parseManifest(manifestBytes());
		expect(parsed.version).toBe("0.3.9");
		expect(parsed.notes).toBe("Fix the updater");
		expect(parsed.assets["linux-x86_64"]).toMatchObject({ size: 1234 });
	});

	it("rejects an invalid checksum or a missing asset table", () => {
		expect(() =>
			parseManifest(
				manifestBytes({
					...manifest,
					assets: { "linux-x86_64": { ...manifest.assets["linux-x86_64"], sha256: "xyz" } },
				}),
			),
		).toThrow("Malformed update manifest");
		expect(() => parseManifest(manifestBytes({ version: "0.3.9" }))).toThrow("Malformed update manifest");
	});

	it("selects the platform package key for each supported OS and architecture", () => {
		expect(updateAssetKey("linux", "x64")).toBe("linux-x86_64");
		expect(updateAssetKey("linux", "arm64")).toBe("linux-aarch64");
		expect(updateAssetKey("linux", "x64", "rpm")).toBe("linux-rpm-x86_64");
		expect(updateAssetKey("linux", "arm64", "rpm")).toBe("linux-rpm-aarch64");
		expect(updateAssetKey("win32", "x64")).toBe("windows-x86_64");
		expect(updateAssetKey("win32", "arm64")).toBe("windows-aarch64");
		expect(updateAssetKey("darwin", "arm64")).toBe("darwin-aarch64");
		expect(updateAssetKey("darwin", "x64")).toBe("darwin-x86_64");
		expect(updateAssetKey("freebsd", "x64")).toBeUndefined();
	});
});

describe("semver comparison", () => {
	it("orders releases and prereleases", () => {
		expect(compareVersions("0.3.9", "0.3.8")).toBe(1);
		expect(compareVersions("0.3.8", "0.3.8")).toBe(0);
		expect(compareVersions("0.3.10", "0.3.9")).toBe(1);
		expect(compareVersions("0.4.0-beta.2", "0.4.0")).toBe(-1);
		expect(compareVersions("0.4.0-beta.10", "0.4.0-beta.2")).toBe(1);
		expect(compareVersions("0.4.0", "0.3.99")).toBe(1);
	});

	it("refuses nonsense versions instead of guessing", () => {
		expect(() => compareVersions("latest", "0.3.8")).toThrow("Invalid version");
	});
});
