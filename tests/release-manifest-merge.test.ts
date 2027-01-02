/**
 * Regression checks for merging asynchronous platform builds (such as macOS
 * backfills) into an already-published release manifest.
 *
 * Ensures previously published Linux/Windows/Android assets and release notes
 * are preserved verbatim, tampered input manifests are rejected, and the
 * re-signed output passes the real desktop updater verification code.
 */
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseManifest, verifyManifestSignature } from "../src/main/features/updates/app-update";

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const MERGE_SCRIPT = resolve(process.cwd(), "scripts/merge-release-assets.mjs");

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function createKeyPair() {
	const pair = generateKeyPairSync("ed25519");
	const rawPrivate = Buffer.from(pair.privateKey.export({ format: "der", type: "pkcs8" })).subarray(-32);
	const rawPublic = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" })).subarray(-32);
	const privateKey = createPrivateKey({
		key: Buffer.concat([PKCS8_PREFIX, rawPrivate]),
		format: "der",
		type: "pkcs8",
	});
	return {
		rawPrivateBase64: rawPrivate.toString("base64"),
		rawPublicBase64: rawPublic.toString("base64"),
		sign(bytes: Uint8Array): string {
			return sign(null, Buffer.from(bytes), privateKey).toString("base64");
		},
	};
}

function sha256(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function setupFixture() {
	const dir = mkdtempSync(join(tmpdir(), "pidesk-merge-test-"));
	tempDirs.push(dir);
	const keys = createKeyPair();
	const keyFile = join(dir, "signing.key");
	writeFileSync(keyFile, `${keys.rawPrivateBase64}\n`);

	const configFile = join(dir, "update-config.json");
	writeFileSync(
		configFile,
		JSON.stringify({
			endpoint: "https://github.com/lhz3791/PiDesk/releases/latest/download/latest.json",
			publicKey: keys.rawPublicBase64,
		}),
	);

	const baseManifest = {
		version: "0.5.7",
		publishedAt: "2026-12-30T04:00:00.000Z",
		notes: "Linux + Windows initial release",
		assets: {
			"linux-x86_64": {
				url: "https://github.com/lhz3791/PiDesk/releases/download/v0.5.7/pidesk-desktop_0.5.7_amd64.deb",
				sha256: "a".repeat(64),
				size: 1024,
			},
			"windows-x86_64": {
				url: "https://github.com/lhz3791/PiDesk/releases/download/v0.5.7/pidesk-desktop_0.5.7_x64-setup.exe",
				sha256: "b".repeat(64),
				size: 2048,
			},
			"android-apk": {
				url: "https://github.com/lhz3791/PiDesk/releases/download/v0.5.7/pidesk-mobile_0.5.7.apk",
				sha256: "c".repeat(64),
				size: 3072,
			},
		},
	};
	const manifestFile = join(dir, "latest.json");
	const manifestBytes = Buffer.from(`${JSON.stringify(baseManifest, null, 2)}\n`);
	writeFileSync(manifestFile, manifestBytes);

	const sigFile = join(dir, "latest.json.sig");
	writeFileSync(sigFile, `${keys.sign(manifestBytes)}\n`);

	const armTar = join(dir, "arm64.app.tar.gz");
	const x64Tar = join(dir, "x64.app.tar.gz");
	const armDmg = join(dir, "PiDesk_0.5.7_aarch64.dmg");
	const armTarBytes = Buffer.from("fake-arm64-tarball");
	const x64TarBytes = Buffer.from("fake-x64-tarball");
	writeFileSync(armTar, armTarBytes);
	writeFileSync(x64Tar, x64TarBytes);
	writeFileSync(armDmg, Buffer.from("fake-arm64-dmg"));

	const outDir = join(dir, "out");
	return {
		dir,
		keys,
		keyFile,
		configFile,
		manifestFile,
		sigFile,
		armTar,
		x64Tar,
		armDmg,
		armTarBytes,
		x64TarBytes,
		outDir,
	};
}

describe("merge-release-assets", () => {
	it("merges macOS archives into an existing signed manifest and preserves all existing platforms and notes", () => {
		const fixture = setupFixture();

		execFileSync(
			"node",
			[
				MERGE_SCRIPT,
				"v0.5.7",
				"--mac-tar",
				fixture.armTar,
				"--mac-x64-tar",
				fixture.x64Tar,
				"--extra-asset",
				fixture.armDmg,
				"--manifest",
				fixture.manifestFile,
				"--signature",
				fixture.sigFile,
				"--config",
				fixture.configFile,
				"--out-dir",
				fixture.outDir,
				"--skip-deploy",
			],
			{
				env: { ...process.env, PIDESK_UPDATE_PRIVATE_KEY: fixture.keyFile },
				stdio: "pipe",
			},
		);

		const mergedBytes = readFileSync(join(fixture.outDir, "latest.json"));
		const mergedSig = readFileSync(join(fixture.outDir, "latest.json.sig"), "utf8").trim();

		expect(verifyManifestSignature(mergedBytes, mergedSig, fixture.keys.rawPublicBase64)).toBe(true);
		const parsed = parseManifest(mergedBytes);
		expect(parsed.version).toBe("0.5.7");
		expect(parsed.publishedAt).toBe("2026-12-30T04:00:00.000Z");
		expect(parsed.notes).toBe("Linux + Windows initial release");

		// Existing platforms remain intact.
		expect(parsed.assets["linux-x86_64"]).toMatchObject({ sha256: "a".repeat(64), size: 1024 });
		expect(parsed.assets["windows-x86_64"]).toMatchObject({ sha256: "b".repeat(64), size: 2048 });
		expect(parsed.assets["android-apk"]).toMatchObject({ sha256: "c".repeat(64), size: 3072 });

		// Backfilled macOS archives are added with tagged URLs and real checksums.
		expect(parsed.assets["darwin-aarch64"]).toEqual({
			url: "https://github.com/lhz3791/PiDesk/releases/download/v0.5.7/pidesk-desktop_0.5.7_darwin-aarch64.app.tar.gz",
			sha256: sha256(fixture.armTarBytes),
			size: fixture.armTarBytes.byteLength,
		});
		expect(parsed.assets["darwin-x86_64"]).toEqual({
			url: "https://github.com/lhz3791/PiDesk/releases/download/v0.5.7/pidesk-desktop_0.5.7_darwin-x86_64.app.tar.gz",
			sha256: sha256(fixture.x64TarBytes),
			size: fixture.x64TarBytes.byteLength,
		});

		// Extra DMG is staged for release upload without polluting latest.json.
		expect(readFileSync(join(fixture.outDir, "PiDesk_0.5.7_aarch64.dmg")).toString("utf8")).toBe("fake-arm64-dmg");
		expect(Object.keys(parsed.assets)).toHaveLength(5);
	});

	it("refuses to merge onto a manifest with an invalid signature or mismatched version", () => {
		const fixture = setupFixture();
		writeFileSync(fixture.sigFile, `${"A".repeat(86)}==\n`);

		expect(() =>
			execFileSync(
				"node",
				[
					MERGE_SCRIPT,
					"v0.5.7",
					"--mac-tar",
					fixture.armTar,
					"--manifest",
					fixture.manifestFile,
					"--signature",
					fixture.sigFile,
					"--config",
					fixture.configFile,
					"--out-dir",
					fixture.outDir,
					"--skip-deploy",
				],
				{
					env: { ...process.env, PIDESK_UPDATE_PRIVATE_KEY: fixture.keyFile },
					stdio: "pipe",
				},
			),
		).toThrow();

		// Restore valid signature, then pass the wrong target tag.
		const manifestBytes = readFileSync(fixture.manifestFile);
		writeFileSync(fixture.sigFile, `${fixture.keys.sign(manifestBytes)}\n`);
		expect(() =>
			execFileSync(
				"node",
				[
					MERGE_SCRIPT,
					"v0.5.8",
					"--mac-tar",
					fixture.armTar,
					"--manifest",
					fixture.manifestFile,
					"--signature",
					fixture.sigFile,
					"--config",
					fixture.configFile,
					"--out-dir",
					fixture.outDir,
					"--skip-deploy",
				],
				{
					env: { ...process.env, PIDESK_UPDATE_PRIVATE_KEY: fixture.keyFile },
					stdio: "pipe",
				},
			),
		).toThrow();
	});

	it("refuses to merge onto a signed manifest with missing or blank release notes", () => {
		const fixture = setupFixture();
		const manifest = JSON.parse(readFileSync(fixture.manifestFile, "utf8")) as Record<string, unknown>;

		for (const badNotes of [undefined, "", "   "]) {
			const updated = { ...manifest };
			if (badNotes === undefined) delete updated.notes;
			else updated.notes = badNotes;
			const bytes = Buffer.from(`${JSON.stringify(updated, null, 2)}\n`);
			writeFileSync(fixture.manifestFile, bytes);
			writeFileSync(fixture.sigFile, `${fixture.keys.sign(bytes)}\n`);

			expect(() =>
				execFileSync(
					"node",
					[
						MERGE_SCRIPT,
						"v0.5.7",
						"--mac-tar",
						fixture.armTar,
						"--manifest",
						fixture.manifestFile,
						"--signature",
						fixture.sigFile,
						"--config",
						fixture.configFile,
						"--out-dir",
						fixture.outDir,
						"--skip-deploy",
					],
					{
						env: { ...process.env, PIDESK_UPDATE_PRIVATE_KEY: fixture.keyFile },
						stdio: "pipe",
					},
				),
			).toThrow();
		}
	});
});
