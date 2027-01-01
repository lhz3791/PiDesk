/** Feature public surface. */
export * from "./model";
export { Composer } from "./components/Composer";
export { KernelAuthDialog, PiSetupGuide } from "./components/PiSetupGuide";
export { watchHiddenWindow } from "./hidden-window";
export { useStickToBottom } from "./lib/use-stick-to-bottom";
export {
	StreamingItem,
	TranscriptCwdContext,
	TranscriptList,
	TranscriptReadOnlyContext,
	TranscriptToolsContext,
} from "./components/Transcript";
export { TranscriptScrollbar } from "./components/TranscriptScrollbar";
export { EarlierMessages } from "./components/EarlierMessages";
export { TranscriptView } from "./components/TranscriptView";
export { useTranscriptTail } from "./components/TranscriptTail";
export { ToolDisclosures } from "./components/ToolDisclosures";
