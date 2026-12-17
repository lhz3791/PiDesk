# Main features

Group Node helper operations by capability and export them through the feature's
`index.ts`. For example, `runtime` locates the user's pi CLI. Rust starts and
manages the live RPC children.

Reuse filesystem and path adapters in `src/main/platform/`. When adding a helper
operation that writes shared files, check the write lock in `src-tauri/src/tools.rs`
and any native handler that writes the same files.
