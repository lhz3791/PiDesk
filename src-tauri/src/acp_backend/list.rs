use super::*;

/// Merge the workspace's session list, optionally retaining its initialized
/// OpenCode process for one foreground open.
pub fn sync_remote_sessions(
    harness: HarnessId,
    executable: &Path,
    cwd: &str,
    index: &SessionIndex,
    reservation: Option<standby::Reservation>,
) -> Result<bool> {
    let park = reservation
        .filter(|_| harness == HarnessId::OpenCode)
        .and_then(|ticket| ticket.prepare(executable, cwd));
    let (program, args) = spawn_spec(harness, executable)?;
    let (rpc, rx) = AcpRpc::spawn(&program, &args, Path::new(cwd))?;
    let handoff = if let Some(park) = park {
        Some((park, rx))
    } else {
        // Short-lived listing commands have no session bridge to drain stderr.
        thread::spawn(move || for _ in rx {});
        None
    };
    // Windows OpenCode boots a separate local service before replying to
    // initialize. Start its shared schema read while that service boots.
    if handoff.is_some() {
        opencode::SchemaProbe::start(executable, cwd, None);
    }
    let timeout = if harness == HarnessId::Grok
        || (cfg!(windows) && harness == HarnessId::OpenCode)
    {
        INIT_TIMEOUT
    } else {
        LIST_TIMEOUT
    };
    let init = initialize(&rpc, timeout)?;
    if !init["agentCapabilities"]["sessionCapabilities"]["list"].is_object() {
        return Ok(false);
    }
    let list_timeout = if harness == HarnessId::Grok {
        INIT_TIMEOUT
    } else {
        LIST_TIMEOUT
    };
    let listed = rpc.request("session/list", json!({"cwd": cwd}), Some(list_timeout))?;
    let rows = listed["sessions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let changed = index.merge_remote(harness, cwd, rows);
    if let Some((park, rx)) = handoff {
        park(standby::Initialized { rpc, rx, init });
    }
    Ok(changed)
}
