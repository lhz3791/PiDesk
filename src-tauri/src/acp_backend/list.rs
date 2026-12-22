use super::*;

/// Runs a short-lived `initialize` + `session/list` against an ACP harness and
/// merges matching workspace sessions into `index`.
pub fn sync_remote_sessions(
    harness: HarnessId,
    executable: &Path,
    cwd: &str,
    index: &SessionIndex,
) -> Result<bool> {
    let (program, args) = spawn_spec(harness, executable)?;
    let (rpc, rx) = AcpRpc::spawn(&program, &args, Path::new(cwd))?;
    thread::spawn(move || for _ in rx {});
    let res = (|| -> Result<bool> {
        let init = rpc.request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {"name": "pidesk", "version": env!("CARGO_PKG_VERSION")},
            }),
            Some(LIST_TIMEOUT),
        )?;
        let has_list = init["agentCapabilities"]["sessionCapabilities"]["list"].is_object();
        if !has_list {
            return Ok(false);
        }
        let listed = rpc.request("session/list", json!({"cwd": cwd}), Some(LIST_TIMEOUT))?;
        let rows = listed["sessions"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        Ok(index.merge_remote(harness, cwd, rows))
    })();
    rpc.stop();
    res
}
