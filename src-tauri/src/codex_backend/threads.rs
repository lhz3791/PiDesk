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

pub(super) fn open(
    rpc: &AcpRpc,
    projector: &Mutex<CodexProjector>,
    cwd: &str,
    existing_thread_id: Option<&str>,
    fetch_models: bool,
) -> Result<String> {
    // The catalog and thread are independent RPCs. Apply the settings only
    // after both complete so a missing effort still uses the model's default.
    let (opened, read) = thread::scope(|scope| -> Result<_> {
        if fetch_models {
            scope.spawn(|| {
                if let Ok(models) = rpc.request("model/list", json!({}), Some(LIST_TIMEOUT)) {
                    projector.lock().unwrap().load_models(&models);
                }
            });
        }
        let Some(tid) = existing_thread_id else {
            let started =
                rpc.request("thread/start", json!({"cwd": cwd}), Some(SESSION_TIMEOUT))?;
            return Ok((started, None));
        };
        let resumed = rpc.request(
            "thread/resume",
            json!({"threadId": tid, "cwd": cwd}),
            Some(SESSION_TIMEOUT),
        )?;
        let read = if turns(&resumed).is_empty() {
            rpc.request(
                "thread/read",
                json!({"threadId": tid, "includeTurns": true}),
                Some(LIST_TIMEOUT),
            )
            .ok()
        } else {
            None
        };
        Ok((resumed, read))
    })?;

    let mut p = projector.lock().unwrap();
    p.apply_thread_settings(&opened);
    p.history_mode = opened["thread"]["historyMode"].as_str().map(str::to_owned);
    if let Some(tid) = existing_thread_id {
        if let Some(extra) = &read {
            p.apply_thread_settings(extra);
        }
        let history = turns(read.as_ref().unwrap_or(&opened));
        if !history.is_empty() {
            p.replay_turns(history);
        }
        return Ok(tid.to_owned());
    }
    opened["thread"]["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .context("Codex app-server did not return a thread id")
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
    ensure!(!backend.turn.streaming(), "Codex turn is still running");

    let old_tid = backend.thread_id();
    let old_ref = backend.session_ref();
    let old_fresh = backend.created_fresh.load(SeqCst);
    let old_empty = backend.projector.lock().unwrap().message_count() == 0;
    if !old_tid.is_empty() {
        if old_fresh && old_empty {
            let _ = backend.rpc.request(
                "thread/delete",
                json!({"threadId": old_tid}),
                Some(Duration::from_secs(2)),
            );
            backend.loaded_threads.lock().unwrap().remove(&old_ref);
            backend.index.remove(&old_ref);
        } else {
            let _ = backend.rpc.request(
                "thread/unsubscribe",
                json!({"threadId": old_tid}),
                Some(Duration::from_secs(2)),
            );
        }
    }

    backend.replaying.store(true, SeqCst);
    let _replay_guard = ReplayGuard(&backend.replaying);
    backend.rpc.flush_updates();
    backend.pending_approvals.lock().unwrap().clear();
    let need_models = {
        let mut p = backend.projector.lock().unwrap();
        p.reset_for_thread();
        p.models.is_empty()
    };
    *backend.thread_slot.lock().unwrap() = existing_thread_id.unwrap_or_default().to_owned();

    let next_tid = open(
        &backend.rpc,
        &backend.projector,
        &backend.cwd,
        existing_thread_id,
        need_models,
    )?;
    let next_ref = session_ref(&next_tid);
    let mode = backend.projector.lock().unwrap().history_mode.clone();
    let caps = branches::capabilities(&backend.executable, mode.as_deref());
    *backend.thread_slot.lock().unwrap() = next_tid;
    *backend.session_ref.lock().unwrap() = next_ref.clone();
    backend
        .loaded_threads
        .lock()
        .unwrap()
        .insert(next_ref.clone());
    backend
        .created_fresh
        .store(existing_thread_id.is_none(), SeqCst);
    *backend.created_at.lock().unwrap() = now_iso();
    *backend.capabilities.lock().unwrap() = caps.clone();
    backend.replaying.store(false, SeqCst);
    backend.sync_index(IndexUpdate::Replay);
    Ok(SwitchedSession {
        session_ref: next_ref,
        capabilities: caps,
    })
}

fn turns(response: &Value) -> &[Value] {
    response["thread"]["turns"]
        .as_array()
        .map_or(&[], Vec::as_slice)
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
