//! ACP's session/fork copies the entire session. OpenCode's CLI also exposes
//! message boundaries and chat-only reverts through its local API.
use super::{extract_config_options, load_session, AcpBackend, AcpProjector, IndexUpdate};
use crate::{
    harness::{HarnessId, SessionRef},
    process_tree::ProcessTree,
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant, SystemTime},
};

#[derive(Clone)]
pub(super) struct OpenCode {
    executable: PathBuf,
    cwd: PathBuf,
    session: String,
    session_get: bool,
}

struct Support {
    fork: bool,
    edit: bool,
    session_get: bool,
}

// The sidebar and foreground can discover the same binary concurrently.
// Share the in-flight read as well as its result, never a session ID.
#[derive(Clone)]
pub(super) struct SchemaProbe {
    executable: PathBuf,
    stamp: (u64, u64, SystemTime),
    started: Instant,
    support: Arc<OnceLock<Option<Support>>>,
}

static PROBE: Mutex<Option<SchemaProbe>> = Mutex::new(None);

fn valid_id(id: &str, prefix: &str) -> bool {
    id.starts_with(prefix)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

impl SchemaProbe {
    pub(super) fn start(executable: &Path, cwd: &str, existing_id: Option<&str>) -> Option<Self> {
        if existing_id.is_some_and(|id| !valid_id(id, "ses")) {
            return None;
        }
        let meta = executable.metadata().ok()?;
        let stamp = (
            crate::sessions::file_identity(&meta),
            meta.len(),
            meta.modified().ok()?,
        );
        let mut cached = PROBE.lock().unwrap();
        if let Some(hit) = cached.as_ref().filter(|p| {
            p.executable == executable
                && p.stamp == stamp
                && (!matches!(p.support.get(), Some(None))
                    || p.started.elapsed() < Duration::from_secs(30))
        }) {
            return Some(hit.clone());
        }
        let probe = Self {
            executable: executable.into(),
            stamp,
            started: Instant::now(),
            support: Arc::default(),
        };
        let worker = probe.clone();
        let cwd = PathBuf::from(cwd);
        thread::Builder::new()
            .spawn(move || {
                worker.read(&cwd);
            })
            .ok()?;
        *cached = Some(probe.clone());
        Some(probe)
    }

    fn read(&self, cwd: &Path) -> Option<&Support> {
        self.support
            .get_or_init(|| {
                // On Windows even a local standalone API can take several seconds
                // to start. Overlap it with ACP startup instead of dropping features.
                let timeout = if cfg!(windows) { 10 } else { 2 };
                let schema = OpenCode::run_cli(
                    &self.executable,
                    cwd,
                    &["GET", "/openapi.json"],
                    Duration::from_secs(timeout),
                )
                .ok()?;
                let (fork, edit) = OpenCode::supported_actions(&schema)?;
                let session_get = schema["paths"]["/api/session/{sessionID}"]["get"]["operationId"]
                    == "session.get";
                Some(Support {
                    fork,
                    edit,
                    session_get,
                })
            })
            .as_ref()
    }

    pub(super) fn bind(self, cwd: &str, session: &str, caps: &mut Value) -> Option<OpenCode> {
        if !valid_id(session, "ses") {
            return None;
        }
        let probe = self.read(Path::new(cwd))?;
        caps["fork"] = json!(probe.fork && caps["loadSession"] == true);
        if probe.edit && caps["loadSession"] == true {
            caps["revert"] = json!("chat-only");
        }
        Some(OpenCode {
            executable: self.executable.clone(),
            cwd: cwd.into(),
            session: session.into(),
            session_get: probe.session_get,
        })
    }
}

impl OpenCode {
    fn supported_actions(schema: &Value) -> Option<(bool, bool)> {
        let paths = &schema["paths"];
        let operation = |suffix: &str, method: &str| {
            &paths[format!("/api/session/{{sessionID}}/{suffix}")][method]
        };
        if operation("message", "get")["operationId"] != "session.message.list" {
            return None;
        }
        // Timing needs only message.list. Fetching a draft is specific to branching.
        if operation("message/{messageID}", "get")["operationId"] != "session.message.get" {
            return Some((false, false));
        }
        let supports = |op: &Value, field: &str| {
            op["requestBody"]["content"]["application/json"]["schema"]["properties"][field]
                .is_object()
        };
        let fork = operation("fork", "post");
        let stage = operation("revert/stage", "post");
        let can_fork = fork["operationId"] == "session.fork" && supports(fork, "before");
        let can_edit = stage["operationId"] == "session.revert.stage"
            && supports(stage, "files")
            && operation("revert/commit", "post")["operationId"] == "session.revert.commit";
        Some((can_fork, can_edit))
    }

    // Use the same local profile as 'opencode acp', without depending on a
    // running desktop service or exposing its credentials to the WebView.
    fn run(&self, args: &[&str]) -> Result<Value> {
        self.run_with_timeout(args, Duration::from_secs(10))
    }

    fn run_with_timeout(&self, args: &[&str], timeout: Duration) -> Result<Value> {
        Self::run_cli(&self.executable, &self.cwd, args, timeout)
    }

    fn run_cli(executable: &Path, cwd: &Path, args: &[&str], timeout: Duration) -> Result<Value> {
        let mut cmd = crate::child(executable);
        cmd.current_dir(cwd)
            .args(["api", "--standalone"])
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        ProcessTree::prepare(&mut cmd);
        let mut child = cmd.spawn()?;
        let tree = ProcessTree::attach(&child);
        let stdout = child.stdout.take().context("Missing OpenCode output")?;
        let reader = thread::spawn(move || {
            let mut bytes = Vec::new();
            stdout.take(64 * 1024 * 1024).read_to_end(&mut bytes)?;
            std::io::Result::Ok(bytes)
        });
        let deadline = Instant::now() + timeout;
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if Instant::now() >= deadline {
                let snapshot = tree.snapshot(&child);
                tree.force_kill(&mut child, &snapshot);
                let _ = child.wait();
                bail!("OpenCode API timed out");
            }
            thread::sleep(Duration::from_millis(15));
        };
        tree.cleanup_after_exit();
        let bytes = reader
            .join()
            .map_err(|_| anyhow::anyhow!("Could not read OpenCode response"))??;
        ensure!(status.success(), "OpenCode {} failed ({status})", args[0]);
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_slice(&bytes)?)
    }

    fn call(&self, operation: &str, args: &[&str]) -> Result<Value> {
        let sid = format!("sessionID={}", self.session);
        let mut params: Vec<&str> = vec![operation, "--param", &sid];
        params.extend_from_slice(args);
        self.run(&params)
    }

    // ACP replay omits historical counts, and prompt totals exclude work
    // such as title generation. Reconcile once per load or finished prompt.
    pub fn restore_stats_async(
        &self,
        projector: std::sync::Arc<Mutex<AcpProjector>>,
        event_tx: std::sync::mpsc::SyncSender<super::BridgeItem>,
        session_id: String,
        session_ref: String,
    ) {
        if !self.session_get {
            return;
        }
        let Some(ticket) = projector.lock().unwrap().take_totals_refresh() else {
            return;
        };
        let api = self.clone();
        thread::spawn(move || {
            let sid = format!("sessionID={}", api.session);
            if let Ok(reply) = api.run_with_timeout(
                &["session.get", "--param", &sid],
                Duration::from_millis(1500),
            ) {
                if reply["data"]["id"] == api.session {
                    let stats = {
                        let mut p = projector.lock().unwrap();
                        if !p.restore_usage(&reply["data"], ticket) {
                            return;
                        }
                        p.build_stats(&session_id, &session_ref)
                    };
                    let _ = event_tx.send(super::BridgeItem::Event(json!({
                        "type": "session_stats",
                        "stats": stats,
                    })));
                }
            }
        });
    }

    // Usually one local read. Long turns can cross a page, so follow
    // opaque cursors within the same deadline, outside the projector lock.
    pub fn response_rows(&self, projector: &Mutex<AcpProjector>) -> Option<Vec<Value>> {
        let (limit, started) = projector.lock().unwrap().response_query();
        let deadline = Instant::now() + Duration::from_millis(1500);
        let sid = format!("sessionID={}", self.session);
        let limit_param = format!("limit={limit}");
        let mut order = "order=desc".to_owned();
        let mut rows = Vec::new();
        let mut assistant = false;
        loop {
            let mut reply = self
                .run_with_timeout(
                    &[
                        "session.message.list",
                        "--param", &sid,
                        "--param", &order,
                        "--param", &limit_param,
                    ],
                    deadline.checked_duration_since(Instant::now())?,
                )
                .ok()?;
            let page = reply["data"].as_array_mut()?;
            let full = page.len() >= limit;
            for row in page.drain(..) {
                if row["time"]["created"].as_i64().is_some_and(|t| t < started) {
                    return Some(rows);
                }
                if assistant && row["type"] == "idle" {
                    rows.push(row);
                    return Some(rows);
                }
                assistant |= row["type"] == "assistant";
                rows.push(row);
            }
            let Some(cursor) = reply["cursor"]["next"].as_str().filter(|_| full) else {
                return Some(rows);
            };
            let next = format!("cursor={cursor}");
            if next == order {
                return None;
            }
            order = next;
        }
    }

    pub fn points(&self, projector: &Mutex<AcpProjector>) -> Result<Value> {
        let mut points = Vec::new();
        let mut cursor: Option<String> = None;
        let mut seen = std::collections::HashSet::new();
        loop {
            let mut params = vec!["--param", "type=user", "--param", "limit=100", "--param", "order=asc"];
            let cursor_param = cursor.as_deref().map(|c| format!("cursor={c}"));
            if let Some(ref cp) = cursor_param {
                params.push("--param");
                params.push(cp);
            }
            let reply = self.call("session.message.list", &params)?;
            let rows = reply["data"]
                .as_array()
                .context("Missing OpenCode messages")?;
            for row in rows {
                ensure!(
                    row["type"] == "user" && row["text"].is_string() && row["id"].is_string(),
                    "Invalid OpenCode message"
                );
                points.push(json!({"entryId":row["id"],"text":row["text"]}));
            }
            // OpenCode can return a next cursor even on its final non-empty page.
            if rows.len() < 100 {
                break;
            }
            let Some(next) = reply["cursor"]["next"].as_str() else {
                break;
            };
            ensure!(seen.insert(next.to_owned()), "Repeated OpenCode cursor");
            cursor = Some(next.to_owned());
        }
        ensure!(
            projector.lock().unwrap().bind_prompt_ids(&points),
            "OpenCode session changed"
        );
        Ok(Value::Array(points))
    }

    fn draft(&self, id: &str) -> Result<Value> {
        ensure!(valid_id(id, "msg_"), "Invalid OpenCode message id");
        let reply = self.call(
            "session.message.get",
            &["--param", &format!("messageID={id}")],
        )?;
        let row = &reply["data"];
        ensure!(
            row["id"] == id && row["type"] == "user" && row["text"].is_string(),
            "User message not found"
        );
        let images: Vec<_> = row["files"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|file| {
                let mime = file["mime"].as_str().filter(|m| m.starts_with("image/"))?;
                let data = file["data"].as_str()?;
                Some(json!({"type":"image","mimeType":mime,"data":data}))
            })
            .collect();
        Ok(json!({"text":row["text"], "images":images}))
    }

    pub fn fork(&self, id: &str) -> Result<Value> {
        let mut draft = self.draft(id)?;
        let reply = self.call(
            "session.fork",
            &["--data", &json!({"before":id}).to_string()],
        )?;
        let target = reply["data"]["id"]
            .as_str()
            .context("Missing forked session id")?;
        ensure!(
            valid_id(target, "ses") && target != self.session,
            "Invalid forked session"
        );
        draft["sessionPath"] = json!(SessionRef {
            harness: HarnessId::OpenCode,
            native_id: target.to_owned()
        }
        .format());
        draft["cancelled"] = json!(false);
        Ok(draft)
    }

    pub fn revert(&self, backend: &AcpBackend, id: &str) -> Result<Value> {
        ensure!(
            !backend.streaming.load(std::sync::atomic::Ordering::SeqCst),
            "OpenCode turn is still running"
        );
        let projector = &backend.projector;
        let end = projector
            .lock()
            .unwrap()
            .prompt_position(id)
            .context("OpenCode message not found")?;
        let draft = self.draft(id)?;
        // ACP replays the original history until the boundary is committed.
        let reply = self.call(
            "session.revert.stage",
            &["--data", &json!({"messageID":id,"files":false}).to_string()],
        )?;
        ensure!(
            reply["data"]["messageID"] == id,
            "Unexpected OpenCode revert boundary"
        );
        self.call("session.revert.commit", &[])?;

        // The edit has committed. Even if ACP cannot replay it, keep the
        // matching prefix and return the draft instead of losing the prompt.
        let mut fresh = AcpProjector::new(backend.harness);
        fresh.replaying = true;
        let previous = std::mem::replace(&mut *projector.lock().unwrap(), fresh);
        match load_session(&backend.rpc, projector, &self.session, &backend.cwd) {
            Ok(loaded) => {
                let mut p = projector.lock().unwrap();
                let next_opts = extract_config_options(&loaded);
                if next_opts.as_array().is_some_and(|a| !a.is_empty()) {
                    p.config_options = next_opts;
                } else {
                    p.config_options = previous.config_options;
                }
                if p.session_name.is_none() {
                    p.session_name = previous.session_name;
                }
            }
            Err(_) => projector.lock().unwrap().retain_prefix(previous, end),
        }
        backend.sync_index(IndexUpdate::Revert);
        Ok(draft)
    }
}

/// Best-effort deletion of an inactive OpenCode session through its local API.
pub fn delete_remote_session(executable: &Path, cwd: &str, session_id: &str) -> Result<()> {
    ensure!(valid_id(session_id, "ses"), "Invalid OpenCode session id");
    let api = OpenCode {
        executable: executable.into(),
        cwd: cwd.into(),
        session: session_id.into(),
        session_get: false,
    };
    let sid = format!("sessionID={session_id}");
    api.run_with_timeout(
        &["session.delete", "--param", &sid],
        Duration::from_secs(5),
    )?;
    Ok(())
}

#[cfg(all(test, unix))]
#[test]
fn prestarted_schema_read_serves_multiple_sessions_once() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("opencode");
    std::os::unix::fs::symlink("/bin/sh", &cli)?;
    std::fs::write(
        dir.path().join("api"),
        r#"echo x >> probes
echo '{"paths":{"/api/session/{sessionID}/message":{"get":{"operationId":"session.message.list"}},"/api/session/{sessionID}/message/{messageID}":{"get":{"operationId":"session.message.get"}}}}'
"#,
    )?;
    let probe = SchemaProbe::start(&cli, cwd, None).unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while probe.support.get().is_none() {
        ensure!(Instant::now() < deadline, "probe did not start before binding");
        thread::sleep(Duration::from_millis(10));
    }
    for id in ["ses_first", "ses_second"] {
        let api = probe.clone().bind(cwd, id, &mut json!({})).unwrap();
        assert_eq!(api.session, id);
    }
    assert_eq!(std::fs::read_to_string(dir.path().join("probes"))?, "x\n");
    Ok(())
}
