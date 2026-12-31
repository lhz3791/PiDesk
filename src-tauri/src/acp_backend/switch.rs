//! In-place session switching for live ACP backends (`opencode acp`, `claude-agent-acp`, etc.).
use super::*;

pub(super) fn patch_option_value(mut opts: Value, option_id: &str, value: &str) -> Value {
    if let Some(arr) = opts.as_array_mut() {
        for opt in arr.iter_mut() {
            if opt["id"] == option_id || (option_id == "mode" && opt["category"] == "mode") {
                opt["currentValue"] = Value::String(value.to_owned());
            }
        }
    }
    opts
}

pub(super) fn open_session(
    rpc: &AcpRpc,
    projector: &Mutex<AcpProjector>,
    harness: HarnessId,
    executable: &Path,
    cwd: &str,
    existing_session_id: Option<&str>,
    caps: &mut Value,
) -> Result<(String, Value, Option<opencode::OpenCode>)> {
    let probe = if harness == HarnessId::OpenCode {
        caps["fork"] = json!(false);
        caps["revert"] = json!(false);
        opencode::SchemaProbe::start(executable, cwd, existing_session_id)
    } else {
        None
    };
    let (sid, init_result) = if let Some(sid) = existing_session_id {
        (sid.to_owned(), load_session(rpc, projector, sid, cwd)?)
    } else {
        let created = rpc.request(
            "session/new",
            json!({"cwd": cwd, "mcpServers": []}),
            Some(SESSION_TIMEOUT),
        )?;
        let sid = created["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .context("ACP harness did not return a sessionId")?
            .to_owned();
        (sid, created)
    };

    let api = probe.and_then(|p| p.bind(cwd, &sid, caps));
    let permissions = if harness == HarnessId::Grok {
        Some(grok::permission_option("ask"))
    } else {
        api.as_ref().and_then(opencode::OpenCode::permissions)
    };
    projector.lock().unwrap().session_permissions = permissions;
    Ok((sid, init_result, api))
}

impl AcpBackend {
    // Consume the ID before switching. A failed load leaves the event routing
    // slot pointing at a saved session when the caller stops this child.
    pub(super) fn discard_blank(&self) {
        let Some(id) = self.blank_id.lock().unwrap().take() else {
            return;
        };
        if !self.native_delete
            || self.rpc.ended()
            || self.projector.lock().unwrap().message_count() != 0
        {
            return;
        }
        let path = SessionRef {
            harness: self.harness,
            native_id: id.clone(),
        }
        .format();
        if self
            .rpc
            .request(
                "session/delete",
                json!({"sessionId": id}),
                Some(Duration::from_secs(2)),
            )
            .is_err()
        {
            return;
        }
        self.index.remove(&path);
    }
}

pub(super) fn switch_session(
    backend: &AcpBackend,
    existing_session_id: Option<&str>,
) -> Result<Option<SwitchedSession>> {
    ensure!(!backend.rpc.ended(), "ACP process is not running");
    ensure!(!backend.streaming.load(SeqCst), "ACP turn is still running");

    let mut caps = backend.capabilities();
    if existing_session_id.is_some() && caps["loadSession"] != true {
        return Ok(None);
    }

    backend.discard_blank();
    if backend.native_close && !backend.rpc.ended() {
        let prev_sid = backend.session_id();
        if !prev_sid.is_empty() {
            let _ = backend.rpc.request(
                "session/close",
                json!({"sessionId": prev_sid}),
                Some(Duration::from_secs(2)),
            );
        }
    }
    backend.rpc.flush_updates();
    backend.pending_permissions.lock().unwrap().clear();
    let (prev_config_options, prev_model_meta) = {
        let mut p = backend.projector.lock().unwrap();
        let opts = std::mem::take(&mut p.config_options);
        let meta = std::mem::take(&mut p.model_meta);
        *p = AcpProjector::new(backend.harness);
        p.model_meta = meta.clone();
        (opts, meta)
    };
    *backend.session_slot.lock().unwrap() = existing_session_id.unwrap_or_default().to_owned();

    let (next_sid, init_result, next_opencode) = open_session(
        &backend.rpc,
        &backend.projector,
        backend.harness,
        &backend.executable,
        &backend.cwd,
        existing_session_id,
        &mut caps,
    )?;
    let extracted = extract_config_options(&init_result);
    let next_meta = extract_model_metadata(&init_result);
    {
        let mut p = backend.projector.lock().unwrap();
        if p.model_meta.is_empty() {
            p.model_meta = prev_model_meta;
        }
        if !next_meta.is_empty() {
            p.model_meta.extend(next_meta);
        }
        if extracted.as_array().is_some_and(|a| !a.is_empty()) {
            p.config_options = extracted;
        } else if prev_config_options
            .as_array()
            .is_some_and(|a| !a.is_empty())
        {
            p.config_options = prev_config_options;
        }
        p.sync_model_context_window();
    }

    let next_ref = SessionRef {
        harness: backend.harness,
        native_id: next_sid.clone(),
    }
    .format();
    *backend.session_slot.lock().unwrap() = next_sid.clone();
    *backend.session_ref.lock().unwrap() = next_ref.clone();
    *backend.capabilities.lock().unwrap() = caps.clone();
    *backend.opencode.lock().unwrap() = next_opencode.clone();
    if existing_session_id.is_none() {
        *backend.blank_id.lock().unwrap() = Some(next_sid.clone());
    }
    *backend.created_at.lock().unwrap() = now_iso();
    backend.sync_index(IndexUpdate::Replay);

    if existing_session_id.is_some() {
        if let Some(api) = next_opencode {
            api.restore_stats_async(
                backend.projector.clone(),
                backend.event_tx.clone(),
                next_sid,
                next_ref.clone(),
            );
        }
    }
    Ok(Some(SwitchedSession {
        session_ref: next_ref,
        capabilities: caps,
    }))
}

impl AcpBackend {
    pub(super) fn sync_index(&self, source: IndexUpdate) {
        let (name, count, first) = {
            let p = self.projector.lock().unwrap();
            (
                p.session_name.clone(),
                p.message_count(),
                p.first_message.clone(),
            )
        };
        if count == 0 && !matches!(source, IndexUpdate::Revert) {
            return;
        }
        self.index.upsert(
            source,
            AcpSessionRecord {
                path: self.session_ref(),
                id: self.session_id(),
                harness_id: self.harness.as_str().to_owned(),
                cwd: self.cwd.clone(),
                name,
                created: self.created_at.lock().unwrap().clone(),
                modified: now_iso(),
                message_count: count,
                first_message: first,
            },
        );
    }

    pub(super) fn build_state(&self) -> Value {
        let p = self.projector.lock().unwrap();
        let mut state = json!({
            "sessionId": self.session_id(),
            "sessionFile": self.session_ref(),
            "thinkingLevel": current_thinking_level(&p.config_options),
            "isStreaming": self.streaming.load(SeqCst),
            "isCompacting": false,
            "autoCompactionEnabled": false,
            "messageCount": p.message_count(),
            "pendingMessageCount": 0,
            "configOptions": p.visible_options(),
        });
        if let Some(model) =
            current_model_with_meta(&p.config_options, self.harness, &p.model_meta)
        {
            state["model"] = model;
        }
        if let Some(name) = &p.session_name {
            state["sessionName"] = Value::String(name.clone());
        }
        state
    }
}
