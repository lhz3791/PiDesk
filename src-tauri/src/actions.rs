//! Closed mapping from desktop operations to pi RPC. The WebView cannot pass
//! arbitrary RPC verbs, process arguments, tool paths or runtime metadata.
mod favorites;
mod model_controls;

use crate::{
    agent::{idle, Agent, Agents},
    string,
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    sync::{atomic::Ordering::SeqCst, Arc},
};

fn live(a: &Agent) -> Result<Value> {
    ensure!(a.ready.load(SeqCst), "Session is loading");
    let s = a.state()?;
    let mut info = json!({
        "sessionKey": a.key(),
        "sessionFile": a.file().context("Session has no file")?,
        "sessionId": s["sessionId"],
        "cwd": a.cwd,
        "harnessId": a.harness.as_str(),
        "isStreaming": s["isStreaming"],
        "messageCount": s["messageCount"],
    });
    if s["sessionName"].is_string() {
        info["sessionName"] = s["sessionName"].clone()
    }
    Ok(info)
}
fn classify_compaction_failure(message: &str) -> Value {
    let text = message.to_lowercase();
    for (needle, problem) in [
        ("session too small", "too-small"),
        ("nothing to compact", "too-small"),
        ("already compacted", "already-compacted"),
        ("compaction cancelled", "cancelled"),
    ] {
        if text.contains(needle) {
            return json!({"ok": false, "problem": problem});
        }
    }
    json!({"ok": false, "problem": "failed", "detail": message})
}

impl Agents {
    // Pages and gauges belong to a visible session. Never hold the registry
    // lock across a backend read, and reject key reuse or a retired child.
    pub(crate) fn read_view(
        &self,
        key: &str,
        read: impl FnOnce(&Agent) -> Result<Value>,
    ) -> Result<Value> {
        let lookup = || {
            let book = self.book.lock().unwrap();
            let retained = book.active == key
                || book.pinned.contains(key)
                || book.remote_pinned.values().any(|s| s.contains(key));
            ensure!(retained, "Session changed");
            let agent = book.list.get(key).context("Session changed")?;
            ensure!(
                !agent.switching.load(SeqCst) && agent.key() == key,
                "Session changed"
            );
            Ok(agent.clone())
        };
        let agent = lookup()?;
        let result = read(&agent)?;
        let _guard = self.switch.lock().unwrap();
        ensure!(Arc::ptr_eq(&agent, &lookup()?), "Session changed");
        Ok(result)
    }

    pub fn action(&self, channel: &str, args: &Value) -> Result<Value> {
        self.action_for(channel, args, None)
    }

    pub fn action_for(
        &self,
        channel: &str,
        args: &Value,
        target_key: Option<&str>,
    ) -> Result<Value> {
        let targeted = target_key.is_some_and(|s| !s.is_empty());
        let first = &args[0];
        let second = &args[1];
        match channel {
            "pi:live-session" => {
                return Ok(self
                    .active()
                    .and_then(|a| live(&a).ok())
                    .unwrap_or_default())
            }
            "pi:live-sessions" => {
                return Ok(Value::Array(
                    self.all().iter().filter_map(|a| live(a).ok()).collect(),
                ))
            }
            "pi:retain-sessions" => {
                self.retain(first);
                return Ok(Value::Null);
            }
            "pi:get-state" => {
                let target = if first.as_str().is_some_and(|s| !s.is_empty()) {
                    self.find(first.as_str())
                } else {
                    self.resolve_target(target_key).ok()
                };
                return target.context("agent is not running")?.state();
            }
            "pi:get-messages-page" => {
                let key = string(first)?;
                let before = second.as_u64().context("Offset required")? as usize;
                let limit = args
                    .get(2)
                    .and_then(Value::as_u64)
                    .map_or(crate::transcript::TRANSCRIPT_PAGE_SIZE, |n| {
                        (n as usize).clamp(1, 500)
                    });
                return self.read_view(key, |a| {
                    ensure!(
                        a.ready.load(SeqCst) || !a.has_backend(),
                        "Session is loading"
                    );
                    self.messages_page(a, before, limit)
                });
            }
            "pi:get-stats" => {
                let key = match args.get(0) {
                    Some(v) if !v.is_null() => string(v)?.to_owned(),
                    _ => self.active().context("agent is not running")?.key(),
                };
                return self.read_view(&key, |a| {
                    ensure!(a.ready.load(SeqCst), "Session is loading");
                    if a.harness == crate::harness::HarnessId::Pi {
                        a.ask(json!({"type":"get_session_stats"}))
                    } else {
                        a.backend()?.get_stats()
                    }
                });
            }
            "pi:session-usage" | "pi:session-tree" => return self.history(channel, first.as_str()),
            "pi:rename-session"
            | "pi:archive-sessions"
            | "pi:restore-sessions"
            | "pi:delete-sessions" => return self.edit_sessions(channel, args),
            _ => {}
        }
        let a = self.resolve_target(target_key)?;
        ensure!(a.ready.load(SeqCst), "Session is loading");
        let call = |name: &str| a.ask(json!({"type":name}));
        let data = match channel {
            "pi:prompt" | "pi:steer" | "pi:follow-up" => {
                let (kind, msg, images) = match channel {
                    "pi:prompt" => ("prompt", &first["message"], &first["images"]),
                    "pi:steer" => ("steer", first, second),
                    _ => ("follow_up", first, second),
                };
                let mut cmd = json!({"type":kind,"message":string(msg)?});
                if images.is_array() {
                    cmd["images"] = images.clone()
                }
                {
                    let _guard = self.switch.lock().unwrap();
                    ensure!(
                        self.target_ok(&a, targeted) && !self.draining.load(SeqCst),
                        "Session changed"
                    );
                    if a.harness == crate::harness::HarnessId::Codex {
                        ensure!(
                            !a.run.lock().unwrap().compacting,
                            "Codex is compacting context"
                        );
                    }
                    // The UI can still see an idle session while agent_start
                    // travels to it. Route only explicit user sends this way.
                    if kind == "prompt"
                        && a.capabilities.lock().unwrap()["directSteering"] == true
                        && a.state()?["isStreaming"] == true
                    {
                        cmd["type"] = json!("steer");
                    }
                    self.cancel_retry(&a);
                    a.run.lock().unwrap().submitting = true;
                }
                let mut response = self.submit(&a, cmd)?;
                if kind == "prompt" {
                    response
                } else {
                    response["disposition"].take()
                }
            }
            "pi:abort" => {
                self.cancel_retry(&a);
                self.journal.forget(&a);
                a.backend()?.abort()?
            }
            "pi:clear-queue" if a.capabilities.lock().unwrap()["steeringQueue"] != true => {
                json!({"steering":[],"followUp":[]})
            }
            "pi:clear-queue" => {
                let q = call("clear_queue")?;
                a.run.lock().unwrap().submitting = false;
                q
            }
            "pi:get-messages" => {
                let key = string(first)?;
                ensure!(a.key() == key, "Session changed");
                let messages = self.live_messages(&a)?;
                // An idle pi child can change sessions during the read. Wait for
                // its new key to be published without locking across the RPC.
                let _guard = self.switch.lock().unwrap();
                ensure!(a.key() == key && self.target_ok(&a, targeted), "Session changed");
                messages
            }
            "pi:get-models" => a.backend()?.get_models()?,
            "pi:get-model-favorites" | "pi:set-model-favorite" => {
                favorites::favorites(self, &a, args, channel == "pi:set-model-favorite")?
            }
            "pi:cycle-model" => favorites::cycle(self, &a)?,
            "pi:set-model" => a.backend()?.set_model(first, second)?,
            "pi:set-config-option" => a
                .backend()?
                .set_config_option(string(first)?, string(second)?)?,
            "pi:get-thinking-levels" | "pi:set-thinking-level" | "pi:cycle-thinking-level" => {
                model_controls::thinking(&a, channel, first)?
            }
            "pi:get-fork-messages" => {
                if a.harness == crate::harness::HarnessId::Pi {
                    call("get_fork_messages")?["messages"].take()
                } else {
                    a.backend()?.fork_messages()?
                }
            }
            "pi:fork" | "pi:revert" if a.harness != crate::harness::HarnessId::Pi => {
                self.cancel_retry(&a);
                // ACP cancellation is asynchronous. Wait for the final batch
                // without blocking session switches or issuing Pi-only RPCs.
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                while !a.confirmed_idle() && std::time::Instant::now() < deadline {
                    ensure!(self.target_ok(&a, targeted), "Session changed");
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
                let _guard = self.switch.lock().unwrap();
                ensure!(self.target_ok(&a, targeted) && a.confirmed_idle(), "Session is busy");
                let backend = a.backend()?;
                if channel == "pi:fork" {
                    backend.fork(string(first)?)?
                } else {
                    backend.revert(string(first)?)?
                }
            }
            "pi:fork" => {
                self.stop_for_branch_action(&a)?;
                let _guard = self.switch.lock().unwrap();
                ensure!(self.target_ok(&a, targeted) && a.confirmed_idle(), "Session is busy");
                let answer = a.ask(json!({"type":"fork","entryId":first}))?;
                let _ = a.state();
                answer
            }
            "pi:revert" => self.revert(&a, string(first)?)?,
            "pi:compact" => {
                let pi = a.harness == crate::harness::HarnessId::Pi;
                {
                    let _guard = self.switch.lock().unwrap();
                    ensure!(self.target_ok(&a, targeted) && a.confirmed_idle(), "Session is busy");
                    // Pi emits its own lifecycle events. Adapt the other backends
                    // here so the end event reaches the UI before the IPC reply.
                    if pi {
                        a.run.lock().unwrap().compacting = true;
                    } else {
                        let start = json!({"type":"compaction_start","reason":"manual"});
                        self.batch(&a, vec![start]);
                    }
                }
                let answer = if pi {
                    let mut cmd = json!({"type":"compact"});
                    if first.is_string() {
                        cmd["customInstructions"] = first.clone()
                    }
                    a.ask(cmd).map(|_| json!({"ok":true}))
                } else {
                    a.backend()
                        .and_then(|backend| backend.compact(first.as_str()))
                };
                let outcome =
                    answer.unwrap_or_else(|e| classify_compaction_failure(&e.to_string()));
                if pi {
                    a.run.lock().unwrap().compacting = false;
                } else {
                    let mut end = json!({"type":"compaction_end","reason":"manual",
                        "aborted":outcome["problem"] == "cancelled"});
                    if outcome["ok"] != true && end["aborted"] != true {
                        end["errorMessage"] =
                            outcome.get("detail").unwrap_or(&outcome["problem"]).clone();
                    }
                    self.batch(&a, vec![end]);
                }
                outcome
            }
            _ => bail!("Unknown desktop operation: {channel}"),
        };
        Ok(data)
    }
    fn edit_sessions(&self, channel: &str, args: &Value) -> Result<Value> {
        let _guard = self.switch.lock().unwrap();
        if channel == "pi:rename-session" {
            let file = string(&args[0])?;
            let parsed = crate::harness::SessionRef::parse(file)?;
            if parsed.harness != crate::harness::HarnessId::Pi {
                let name = string(&args[1])?;
                let owner_cwd = self.acp_sessions.cwd_of(file);
                self.acp_sessions.rename(file, name)?;
                if let Some(a) = self.find(Some(file)) {
                    if let Ok(backend) = a.backend() {
                        let _ = backend.rename_remote(name.trim());
                    }
                } else if parsed.harness == crate::harness::HarnessId::Codex {
                    if let Some(cwd) = owner_cwd {
                        let native_id = parsed.native_id;
                        let new_name = name.trim().to_owned();
                        std::thread::spawn(move || {
                            let probed =
                                crate::harness::probe_one(crate::harness::HarnessId::Codex, None);
                            if let Some(exe) = probed.executable.filter(|_| {
                                probed.available
                                    && probed.protocol
                                        == crate::harness::HarnessProtocol::CodexAppServer
                            }) {
                                let _ = crate::codex_backend::rename_remote_session(
                                    &exe, &cwd, &native_id, &new_name,
                                );
                            }
                        });
                    }
                } else if parsed.harness == crate::harness::HarnessId::Grok {
                    if let Some(cwd) = owner_cwd {
                        let native_id = parsed.native_id;
                        let new_name = name.trim().to_owned();
                        std::thread::spawn(move || {
                            let probed =
                                crate::harness::probe_one(crate::harness::HarnessId::Grok, None);
                            if let Some(exe) = probed.executable.filter(|_| probed.available) {
                                let _ = crate::acp_backend::rename_grok_remote_session(
                                    &exe, &cwd, &native_id, &new_name,
                                );
                            }
                        });
                    }
                }
                self.changed();
                return Ok(Value::Null);
            }
            if let Some(a) = self.find(Some(file)) {
                if a.ready.load(SeqCst) && a.switch_state()?["sessionFile"] == file {
                    a.ask(json!({"type":"set_session_name","name":string(&args[1])?.trim()}))?;
                    self.changed();
                    return Ok(Value::Null);
                }
            }
        } else {
            let files = args[0].as_array().context("Session paths required")?;
            let mut pi_files = Vec::new();
            let mut acp_refs = Vec::new();
            for file in files {
                let raw = string(file)?;
                let parsed = crate::harness::SessionRef::parse(raw)?;
                if parsed.harness == crate::harness::HarnessId::Pi {
                    self.sessions.check(&parsed.native_id, None)?;
                    pi_files.push(Value::String(raw.to_owned()));
                } else {
                    ensure!(
                        channel == "pi:delete-sessions",
                        "ACP sessions do not support archiving"
                    );
                    acp_refs.push(raw.to_owned());
                }
            }
            let mut targets = Vec::new();
            for a in self.all() {
                if a.file().is_some_and(|p| files.iter().any(|v| v == &p)) {
                    let dead = a.closed.load(SeqCst) || a.backend().is_ok_and(|b| b.ended());
                    ensure!(
                        dead || (a.confirmed_idle() && !self.pinned(&a)),
                        "Wait for the current response to finish"
                    );
                    targets.push(a);
                }
            }
            let mut live_refs = std::collections::HashSet::new();
            for a in targets {
                if channel == "pi:delete-sessions" && a.harness != crate::harness::HarnessId::Pi {
                    if let Some(r) = a.file() {
                        live_refs.insert(r);
                    }
                    if let Ok(backend) = a.backend() {
                        let _ = backend.delete_remote();
                    }
                }
                self.remove(&a)
            }
            if !acp_refs.is_empty() {
                let mut deleted = Vec::new();
                for r in &acp_refs {
                    let owner_cwd = self.acp_sessions.cwd_of(r);
                    if !live_refs.contains(r) {
                        if let (Some(cwd), Ok(parsed)) =
                            (owner_cwd, crate::harness::SessionRef::parse(r))
                        {
                            let harness = parsed.harness;
                            let native_id = parsed.native_id;
                            std::thread::spawn(move || {
                                let probed = crate::harness::probe_one(harness, None);
                                let Some(exe) = probed.executable.filter(|_| probed.available)
                                else {
                                    return;
                                };
                                if harness == crate::harness::HarnessId::Codex
                                    && probed.protocol
                                        == crate::harness::HarnessProtocol::CodexAppServer
                                {
                                    let _ = crate::codex_backend::delete_remote_session(
                                        &exe, &cwd, &native_id,
                                    );
                                } else if harness == crate::harness::HarnessId::OpenCode {
                                    let _ = crate::acp_backend::delete_remote_session(
                                        &exe, &cwd, &native_id,
                                    );
                                } else if harness == crate::harness::HarnessId::Grok {
                                    let _ = crate::acp_backend::delete_grok_remote_session(
                                        &exe, &cwd, &native_id,
                                    );
                                }
                            });
                        }
                    }
                    if self.acp_sessions.remove_and_hide(r) {
                        deleted.push(Value::String(r.clone()));
                    }
                }
                let mut result = if pi_files.is_empty() {
                    json!({
                        "deleted": [],
                        "failed": [],
                        "movedToTrash": 0,
                        "permanentlyDeleted": 0,
                    })
                } else {
                    self.tools.run(channel, json!([pi_files]))?
                };
                if let Some(arr) = result["deleted"].as_array_mut() {
                    arr.extend(deleted.clone());
                }
                let extra = deleted.len() as u64;
                result["permanentlyDeleted"] =
                    json!(result["permanentlyDeleted"].as_u64().unwrap_or(0) + extra);
                self.changed();
                return Ok(result);
            }
        }
        let result = self.tools.run(channel, args.clone())?;
        self.changed();
        Ok(result)
    }
    fn changed(&self) {
        if let Some(a) = self.active() {
            self.events
                .emit("pi:sessions-changed", json!({"cwd":a.cwd}))
        }
    }
    /// Stops an active turn (streaming, compaction, retry, or queued prompts)
    /// before forking or reverting the active session. Runs outside `self.switch`
    /// so abort never blocks session switching while pi unwinds.
    fn stop_for_branch_action(&self, a: &Arc<Agent>) -> Result<()> {
        ensure!(self.is_active(a), "Session changed");
        if !a.busy() && idle(&a.switch_state()?) {
            return Ok(());
        }
        self.cancel_retry(a);
        self.journal.forget(a);
        // Clear queued steering/follow-up messages before aborting so pi does not
        // start another turn while unwinding and `pendingMessageCount` reaches 0.
        let _ = a.ask(json!({"type":"clear_queue"}));
        a.ask(json!({"type":"abort"}))?;
        // `abort` awaits pi's idle boundary, so sync local flags once pi confirms
        // idleness instead of racing the batched event drain thread.
        if idle(&a.switch_state()?) {
            a.run.lock().unwrap().clear_stopped();
        }
        Ok(())
    }
    fn revert(&self, a: &Arc<Agent>, id: &str) -> Result<Value> {
        self.stop_for_branch_action(a)?;
        let _guard = self.switch.lock().unwrap();
        ensure!(
            self.is_active(a) && !a.busy() && idle(&a.switch_state()?),
            "Wait for the current response to finish"
        );
        let file = a.file().context("Session has no file")?;
        let data = a.ask(json!({"type":"get_entries"}))?;
        let entry = data["entries"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|v| v["id"] == id)
            .context("Message not found")?;
        let draft = self.tools.run("cut", json!([file, id, entry]))?;
        let backup = format!("{file}.revert-bak");
        let reload = a.ask(json!({"type":"switch_session","sessionPath":file}));
        if !reload.as_ref().is_ok_and(|r| r["cancelled"] != true) {
            fs::rename(backup, Path::new(&file)).context("Could not restore session backup")?;
            reload?;
            bail!("pi did not switch to that session")
        }
        let _ = fs::remove_file(backup);
        self.cancel_retry(a);
        Ok(draft)
    }
}
