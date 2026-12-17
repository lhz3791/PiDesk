/** Signed desktop app updates. */
export {
	checkAppUpdate,
	compareVersions,
	downloadAppUpdate,
	manifestSignatureUrl,
	parseManifest,
	updateAssetKey,
	verifyManifestSignature,
} from "./app-update";
export type { AppUpdateAsset, AppUpdateManifest } from "./app-update";
