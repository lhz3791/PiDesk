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
export {
	addKernel,
	verifyAddition,
	checkKernels,
	installKernel,
	verifyKernel,
	type KernelInputs,
} from "./kernel-updates";
