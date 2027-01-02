use super::*;

pub(super) fn session_ref(tid: &str) -> String {
    SessionRef {
        harness: HarnessId::Codex,
        native_id: tid.to_owned(),
    }
    .format()
}

pub(super) fn initialize_rpc(rpc: &AcpRpc, timeout: Duration) -> Result<Value> {
    let init = rpc.request(
        "initialize",
        json!({
            "clientInfo": {"name": "pidesk", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": true},
        }),
        Some(timeout),
    )?;
    rpc.notify("initialized", json!({}))?;
    Ok(init)
}

fn format_timestamp(raw: &Value) -> Option<String> {
    if let Some(secs) = raw.as_i64() {
        if let Ok(dt) = OffsetDateTime::from_unix_timestamp(secs) {
            if let Ok(s) = dt.format(&Rfc3339) {
                return Some(s);
            }
        }
    }
    raw.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

pub(crate) fn is_writer_lock_error(err: &anyhow::Error) -> bool {
    err.to_string()
        .to_ascii_lowercase()
        .contains("already has an active writer")
}

pub(super) const AUTH_REQUIRED: &str = "Authentication required";

// A local account selection can be read without waiting for remote workspace
// metadata. An absent selection says nothing about API keys or legacy servers.
fn active_login(reply: &Value) -> bool {
    let Some(id) = reply["activeSessionId"].as_str().filter(|s| !s.is_empty()) else {
        return false;
    };
    reply["sessions"].as_array().is_some_and(|rows| {
        rows.iter()
            .any(|row| row["isActive"] == true && row["sessionId"] == id)
    })
}

fn needs_login(rpc: &AcpRpc, opened: &Value) -> bool {
    // A custom provider can work without an OpenAI account. Older servers may
    // omit account/read or individual fields, so require an explicit negative.
    if opened["modelProvider"] != "openai" {
        return false;
    }
    if rpc
        .request(
            "accountSession/list",
            json!({"refreshWorkspaceMetadata": false}),
            Some(Duration::from_millis(150)),
        )
        .is_ok_and(|reply| active_login(&reply))
    {
        return false;
    }
    rpc.request(
        "account/read",
        json!({"refreshToken": false}),
        Some(Duration::from_millis(1500)),
    )
    .is_ok_and(|reply| {
        reply["requiresOpenaiAuth"] == true && reply.get("account") == Some(&Value::Null)
    })
}

pub(super) fn open(
    rpc: &AcpRpc,
    projector: &Mutex<CodexProjector>,
    cwd: &str,
    existing_thread_id: Option<&str>,
    fetch_models: bool,
) -> Result<String> {
    // The catalog and thread are independent RPCs. Apply the settings only
    // after both complete so a missing effort still uses the model's default.
    let opened = thread::scope(|scope| -> Result<_> {
        if fetch_models {
            scope.spawn(|| {
                if let Ok(models) = rpc.request("model/list", json!({}), Some(LIST_TIMEOUT)) {
                    projector.lock().unwrap().load_models(&models);
                }
            });
        }
        match existing_thread_id {
            Some(tid) => rpc.request(
                "thread/resume",
                json!({"threadId": tid, "cwd": cwd, "excludeTurns": true}),
                Some(SESSION_TIMEOUT),
            ),
            None => rpc.request("thread/start", json!({"cwd": cwd}), Some(SESSION_TIMEOUT)),
        }
    })?;

    // Codex accepts thread/start without credentials and retries the first
    // turn on 401. Keep history readable, but send new sessions to setup.
    let login_required = needs_login(rpc, &opened);
    if login_required && existing_thread_id.is_none() {
        if let Some(id) = opened["thread"]["id"].as_str().filter(|s| !s.is_empty()) {
            let _ = rpc.request(
                "thread/delete",
                json!({"threadId": id}),
                Some(Duration::from_secs(1)),
            );
        }
        anyhow::bail!(AUTH_REQUIRED);
    }
    {
        let mut p = projector.lock().unwrap();
        p.login_required = login_required;
        p.apply_thread_settings(&opened);
        p.history_mode = opened["thread"]["historyMode"].as_str().map(str::to_owned);
    }
    if let Some(tid) = existing_thread_id {
        history::replay(rpc, projector, tid, &opened["thread"])?;
        return Ok(tid.to_owned());
    }
    opened["thread"]["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .context("Codex app-server did not return a thread id")
}

impl CodexBackend {
    pub(super) fn discard_blank(&self) -> bool {
        let empty = self.projector.lock().unwrap().message_count() == 0;
        self.discard_previous_blank(empty)
    }

    fn discard_previous_blank(&self, empty: bool) -> bool {
        let Some(id) = self.blank_id.lock().unwrap().take() else {
            return false;
        };
        if self.rpc.ended() || !empty {
            return false;
        }
        let path = session_ref(&id);
        if self
            .rpc
            .request(
                "thread/delete",
                json!({"threadId": id}),
                Some(Duration::from_secs(2)),
            )
            .is_err()
        {
            return false;
        }
        self.loaded_threads.lock().unwrap().remove(&path);
        self.index.remove(&path);
        true
    }
}

pub(super) fn switch_thread(
    backend: &CodexBackend,
    existing_thread_id: Option<&str>,
) -> Result<SwitchedSession> {
    struct ReplayGuard<'a>(&'a AtomicBool);
    impl Drop for ReplayGuard<'_> {
        fn drop(&mut self) {
            self.0.store(false, SeqCst);
        }
    }
    ensure!(!backend.rpc.ended(), "Codex app-server is not running");
    ensure!(!backend.turn.busy(), "Codex turn is still running");

    // A rejected resume must leave the previous conversation usable behind the preview.
    // Keep its subscription, draft and projector until Codex accepts the new thread.
    let old_tid = backend.thread_id();
    backend.replaying.store(true, SeqCst);
    let _replay_guard = ReplayGuard(&backend.replaying);
    backend.rpc.flush_updates();
    let (mut previous, need_models) = {
        let mut p = backend.projector.lock().unwrap();
        (p.reset_for_thread(), p.models.is_empty())
    };
    *backend.thread_slot.lock().unwrap() = existing_thread_id.unwrap_or_default().to_owned();
    let next_tid = match open(
        &backend.rpc,
        &backend.projector,
        &backend.cwd,
        existing_thread_id,
        need_models,
    ) {
        Ok(tid) => tid,
        Err(err) => {
            backend.rpc.flush_updates();
            *backend.thread_slot.lock().unwrap() = old_tid;
            let mut p = backend.projector.lock().unwrap();
            previous.models = std::mem::take(&mut p.models);
            *p = previous;
            return Err(err);
        }
    };
    backend.pending_approvals.lock().unwrap().clear();
    if !backend.discard_previous_blank(previous.message_count() == 0) && !old_tid.is_empty() {
        let _ = backend.rpc.request(
            "thread/unsubscribe",
            json!({"threadId": old_tid}),
            Some(Duration::from_secs(2)),
        );
    }

    let next_ref = session_ref(&next_tid);
    let mode = backend.projector.lock().unwrap().history_mode.clone();
    let caps = branches::capabilities(&backend.executable, mode.as_deref());
    *backend.thread_slot.lock().unwrap() = next_tid.clone();
    *backend.session_ref.lock().unwrap() = next_ref.clone();
    backend
        .loaded_threads
        .lock()
        .unwrap()
        .insert(next_ref.clone());
    if existing_thread_id.is_none() {
        *backend.blank_id.lock().unwrap() = Some(next_tid);
    }
    *backend.created_at.lock().unwrap() = now_iso();
    *backend.capabilities.lock().unwrap() = caps.clone();
    backend.replaying.store(false, SeqCst);
    backend.sync_index(IndexUpdate::Replay);
    Ok(SwitchedSession {
        session_ref: next_ref,
        capabilities: caps,
    })
}

/// Runs a short-lived `initialize` + `thread/list` against `codex app-server`
/// and merges matching workspace threads into `index`.
pub fn sync_remote_sessions(executable: &Path, cwd: &str, index: &SessionIndex) -> Result<bool> {
    let (rpc, rx) = AcpRpc::spawn(executable, &["app-server", "--stdio"], Path::new(cwd))?;
    thread::spawn(move || for _ in rx {});
    let res = (|| -> Result<bool> {
        initialize_rpc(&rpc, SYNC_TIMEOUT)?;
        let listed = rpc.request(
            "thread/list",
            json!({"cwd": cwd, "limit": 50}),
            Some(SYNC_TIMEOUT),
        )?;
        let normalized: Vec<Value> = listed["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| {
                let id = row["id"].as_str().filter(|s| !s.is_empty())?;
                let mut item = json!({
                    "sessionId": id,
                    "cwd": row["cwd"].as_str().unwrap_or(cwd),
                    "updatedAt": format_timestamp(&row["updatedAt"]),
                });
                if let Some(title) = row["name"].as_str().filter(|s| !s.trim().is_empty()) {
                    item["title"] = Value::String(title.trim().to_owned());
                }
                if let Some(preview) = row["preview"].as_str().filter(|s| !s.trim().is_empty()) {
                    item["firstMessage"] = Value::String(preview.trim().to_owned());
                }
                Some(item)
            })
            .collect();
        Ok(index.merge_remote(HarnessId::Codex, cwd, &normalized))
    })();
    rpc.stop();
    res
}

/// Best-effort deletion (or archiving fallback) of an inactive Codex thread.
pub fn delete_remote_session(executable: &Path, cwd: &str, thread_id: &str) -> Result<()> {
    let (rpc, rx) = AcpRpc::spawn(executable, &["app-server", "--stdio"], Path::new(cwd))?;
    thread::spawn(move || for _ in rx {});
    let res = (|| -> Result<()> {
        initialize_rpc(&rpc, SYNC_TIMEOUT)?;
        let deleted = rpc.request(
            "thread/delete",
            json!({"threadId": thread_id}),
            Some(SYNC_TIMEOUT),
        );
        if deleted.is_err() {
            rpc.request(
                "thread/archive",
                json!({"threadId": thread_id}),
                Some(SYNC_TIMEOUT),
            )?;
        }
        Ok(())
    })();
    rpc.stop();
    res
}

/// Best-effort rename of an inactive Codex thread.
pub fn rename_remote_session(
    executable: &Path,
    cwd: &str,
    thread_id: &str,
    name: &str,
) -> Result<()> {
    let (rpc, rx) = AcpRpc::spawn(executable, &["app-server", "--stdio"], Path::new(cwd))?;
    thread::spawn(move || for _ in rx {});
    let res = (|| -> Result<()> {
        initialize_rpc(&rpc, SYNC_TIMEOUT)?;
        rpc.request(
            "thread/name/set",
            json!({"threadId": thread_id, "name": name}),
            Some(SYNC_TIMEOUT),
        )?;
        Ok(())
    })();
    rpc.stop();
    res
}
