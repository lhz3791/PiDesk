use super::*;
use crate::{acp_rpc::AcpIncoming, kernel::WarmProcess};

pub(crate) struct AcpWarm {
    pub(crate) dialect: &'static dyn dialect::AcpDialect,
    pub(crate) rpc: AcpRpc,
    pub(crate) rx: mpsc::Receiver<AcpIncoming>,
    pub(crate) init: Value,
    pub(crate) ignored_session_id: Option<String>,
}

impl AcpWarm {
    pub(crate) fn drain_benign(&self) -> bool {
        if self.rpc.ended() {
            return false;
        }
        // Never forward a list-time dialog or unrelated notification into a new
        // session. Retire a chatty child instead of draining an unbounded queue.
        for _ in 0..128 {
            match self.rx.try_recv() {
                Ok(AcpIncoming::Stderr(_)) => {}
                Ok(AcpIncoming::Notification { method, params }) => {
                    if !self.dialect.is_benign_standby_notification(
                        &method,
                        &params,
                        self.ignored_session_id.as_deref(),
                    ) {
                        return false;
                    }
                }
                Err(mpsc::TryRecvError::Empty) => return true,
                _ => return false,
            }
        }
        false
    }
}

impl WarmProcess for AcpWarm {
    fn is_usable(&self) -> bool {
        self.drain_benign()
    }

    fn into_any(self: Box<Self>) -> Box<dyn std::any::Any + Send> {
        self
    }
}

/// Merge the workspace's session list, optionally retaining its initialized
/// ACP process for one foreground open.
#[cfg(test)]
pub fn sync_remote_sessions(
    harness: HarnessId,
    executable: &Path,
    cwd: &str,
    index: &SessionIndex,
    reservation: Option<crate::kernel::Reservation>,
) -> Result<bool> {
    sync_remote_sessions_with_notify(harness, executable, cwd, index, reservation, || {})
}

pub fn sync_remote_sessions_with_notify(
    harness: HarnessId,
    executable: &Path,
    cwd: &str,
    index: &SessionIndex,
    reservation: Option<crate::kernel::Reservation>,
    on_listed: impl FnOnce(),
) -> Result<bool> {
    let dialect = dialect::dialect_for(harness);
    let guard = reservation
        .filter(|_| crate::kernel::registry().get(harness).policy().supports_standby)
        .and_then(|ticket| ticket.begin(executable, cwd, ""));
    let warming = guard.is_some();
    if warming {
        dialect.on_pre_init(executable, cwd, None);
    }
    let (program, args) = spawn_spec(harness, executable)?;
    let (rpc, rx) = AcpRpc::spawn(&program, &args, Path::new(cwd))?;
    let rx = if warming {
        Some(rx)
    } else {
        // Short-lived listing commands have no session bridge to drain stderr.
        thread::spawn(move || for _ in rx {});
        None
    };
    let init = initialize(&rpc, dialect.list_init_timeout(warming))?;
    if !init["agentCapabilities"]["sessionCapabilities"]["list"].is_object() {
        return Ok(false);
    }
    let listed = rpc.request(
        "session/list",
        json!({"cwd": cwd}),
        Some(dialect.list_timeout()),
    )?;
    let rows = listed["sessions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let changed = index.merge_remote(harness, cwd, rows);
    if changed {
        // Push sidebar updates before any dialect post-list warmup hook.
        on_listed();
    }
    let (Some(guard), Some(rx)) = (guard, rx) else {
        return Ok(changed);
    };
    if guard.is_abandoned() {
        return Ok(changed);
    }
    let Ok(ignored_session_id) = dialect.warm_after_list(&rpc, cwd, &init) else {
        return Ok(changed);
    };
    guard.finish(Box::new(AcpWarm {
        dialect,
        rpc,
        rx,
        init,
        ignored_session_id,
    }));
    Ok(changed)
}
