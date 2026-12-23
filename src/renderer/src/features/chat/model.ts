/**
 * Chat's pure model surface.
 *
 * The app store imports this, not the feature index: the index also exports
 * components, which import the store, and a store → index import would close
 * that cycle. Everything re-exported here is free of React.
 */
export * from "./lib/attachments";
export * from "./lib/message-timing";
export * from "./lib/search";
export * from "./lib/rate-window";
export * from "./lib/stream-markdown";
export * from "./lib/throughput";
export * from "./lib/tool-preview";
export * from "./lib/transcript";
