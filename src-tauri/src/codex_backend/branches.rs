//! Codex forks and reverts are scoped to a thread and a turn, never a file.
use super::*;
use std::{fs, path::PathBuf, process::Stdio, time::SystemTime};

#[derive(Clone, Copy)]
struct Support {
    fork: bool,
    revert: bool,
}

struct Probe {
    executable: PathBuf,
    stamp: (u64, u64, SystemTime),
    support: Support,
}

static PROBE: Mutex<Option<Probe>> = Mutex::new(None);

// initialize does not advertise individual RPC fields. Older servers may
// silently ignore beforeTurnId and fork the whole conversation.
fn probe(executable: &Path) -> Option<Support> {
    let meta = executable.metadata().ok()?;
    let stamp = (
        crate::sessions::file_identity(&meta),
        meta.len(),
        meta.modified().ok()?,
    );
    let cached = {
        let cache = PROBE.lock().unwrap();
        cache
            .as_ref()
            .filter(|p| p.executable == executable && p.stamp == stamp)
            .map(|p| p.support)
    };
    if let Some(hit) = cached {
        return Some(hit);
    }
    let dir = tempfile::tempdir().ok()?;
    let mut cmd = crate::child(executable);
    cmd.args([
        "app-server",
        "generate-json-schema",
        "--experimental",
        "--out",
    ])
    .arg(dir.path())
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    crate::process_tree::ProcessTree::prepare(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let tree = crate::process_tree::ProcessTree::attach(&child);
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Some(status) = child.try_wait().ok()? {
            tree.cleanup_after_exit();
            if !status.success() {
                return None;
            }
            break;
        }
        if Instant::now() >= deadline {
            let snapshot = tree.snapshot(&child);
            tree.force_kill(&mut child, &snapshot);
            let _ = child.wait();
            return None;
        }
        thread::sleep(Duration::from_millis(15));
    }
    let supports = |name: &str| {
        fs::read(dir.path().join("v2").join(name))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .is_some_and(|s| s["properties"]["beforeTurnId"].is_object())
    };
    let support = Support {
        fork: supports("ThreadForkParams.json"),
        revert: supports("ThreadRevertParams.json"),
    };
    *PROBE.lock().unwrap() = Some(Probe {
        executable: executable.to_owned(),
        stamp,
        support,
    });
    Some(support)
}

pub(super) fn capabilities(executable: &Path, mode: Option<&str>) -> Value {
    let mut caps = codex_capabilities();
    if let Some(support) = mode.and_then(|_| probe(executable)) {
        caps["fork"] = json!(support.fork);
        if support.revert && mode == Some("paginated") {
            caps["revert"] = json!("chat-only");
        }
    }
    caps
}

impl CodexBackend {
    pub(super) fn branch(&self, entry: &str, fork: bool) -> Result<Value> {
        ensure!(!self.turn.streaming(), "Codex turn is still running");
        let (turn, mut draft) = self
            .projector
            .lock()
            .unwrap()
            .branch_draft(entry)
            .context("Codex turn not found")?;
        let tid = self.thread_id();
        let caps = self.capabilities();
        let mut params = json!({"threadId":tid, "beforeTurnId":turn});
        if fork {
            ensure!(caps["fork"] == true, "Codex fork unavailable");
            params["cwd"] = json!(self.cwd);
            // Unsubscribing does not release a fork's writer lock. Let a
            // short-lived app-server create it, then close it before resume.
            params["excludeTurns"] = json!(true);
            let (rpc, rx) = AcpRpc::spawn(
                &self.executable,
                &["app-server", "--stdio"],
                Path::new(&self.cwd),
            )?;
            thread::spawn(move || for _ in rx {});
            initialize_rpc(&rpc, INIT_TIMEOUT)?;
            let result = rpc.request("thread/fork", params, Some(SESSION_TIMEOUT))?;
            rpc.stop();
            let id = result["thread"]["id"]
                .as_str()
                .filter(|id| !id.is_empty() && *id != tid)
                .context("Missing forked Codex thread id")?;
            draft["sessionPath"] = json!(SessionRef {
                harness: HarnessId::Codex,
                native_id: id.to_owned()
            }
            .format());
            draft["cancelled"] = json!(false);
        } else {
            ensure!(
                caps["revert"] == "chat-only",
                "Codex revert unavailable"
            );
            let result = self
                .rpc
                .request("thread/revert", params, Some(SESSION_TIMEOUT))?;
            ensure!(
                result["thread"]["id"] == tid,
                "Unexpected Codex thread"
            );
            self.rpc.flush_updates();
            self.projector.lock().unwrap().revert_before(&turn);
            self.sync_index(IndexUpdate::Revert);
        }
        Ok(draft)
    }
}
