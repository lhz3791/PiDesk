//! Closed mapping from desktop operations to pi RPC. The WebView cannot pass
//! arbitrary RPC verbs, process arguments, tool paths or runtime metadata.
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
    let mut info = json!({"sessionKey":a.key(),"sessionFile":a.file().context("Session has no file")?,"sessionId":s["sessionId"],"cwd":a.cwd,"isStreaming":s["isStreaming"],"messageCount":s["messageCount"]});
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
    pub fn action(&self, channel: &str, args: &Value) -> Result<Value> {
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
                return self
                    .find(first.as_str())
                    .context("pi is not running")?
                    .state()
            }
            "pi:session-usage" | "pi:session-tree" => return self.history(channel, first.as_str()),
            "pi:rename-session"
            | "pi:archive-sessions"
            | "pi:restore-sessions"
            | "pi:delete-sessions" => return self.edit_sessions(channel, args),
            _ => {}
        }
        let a = self.active().context("pi is not running")?;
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
                        self.is_active(&a) && !self.draining.load(SeqCst),
                        "Session changed"
                    );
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
                call("abort")?
            }
            "pi:clear-queue" => {
                let q = call("clear_queue")?;
                a.run.lock().unwrap().submitting = false;
                q
            }
            "pi:get-messages" => self.live_messages(&a)?,
            "pi:get-models" => call("get_available_models")?["models"].take(),
            "pi:get-stats" => call("get_session_stats")?,
            "pi:set-model" => {
                a.ask(json!({"type":"set_model","provider":first,"modelId":second}))?
            }
            "pi:cycle-model" => call("cycle_model")?
                .get("model")
                .cloned()
                .unwrap_or_default(),
            "pi:get-thinking-levels" => call("get_available_thinking_levels")?["levels"].take(),
            "pi:set-thinking-level" => a.ask(json!({"type":"set_thinking_level","level":first}))?,
            "pi:cycle-thinking-level" => call("cycle_thinking_level")?
                .get("level")
                .cloned()
                .unwrap_or_default(),
            "pi:get-fork-messages" => call("get_fork_messages")?["messages"].take(),
            "pi:fork" => {
                self.stop_for_branch_action(&a)?;
                let _guard = self.switch.lock().unwrap();
                ensure!(self.is_active(&a) && a.confirmed_idle(), "Session is busy");
                let answer = a.ask(json!({"type":"fork","entryId":first}))?;
                let _ = a.state();
                answer
            }
            "pi:revert" => self.revert(&a, string(first)?)?,
            "pi:compact" => {
                let mut cmd = json!({"type":"compact"});
                if first.is_string() {
                    cmd["customInstructions"] = first.clone()
                }
                {
                    let _guard = self.switch.lock().unwrap();
                    ensure!(self.is_active(&a) && a.confirmed_idle(), "Session is busy");
                    a.run.lock().unwrap().compacting = true;
                }
                let answer = a.ask(cmd);
                a.run.lock().unwrap().compacting = false;
                match answer {
                    Ok(_) => json!({"ok":true}),
                    Err(e) => classify_compaction_failure(&e.to_string()),
                }
            }
            _ => bail!("Unknown desktop operation: {channel}"),
        };
        Ok(data)
    }
    fn history(&self, channel: &str, file: Option<&str>) -> Result<Value> {
        let agent = self.find(file);
        if let Some(a) = agent.as_ref().filter(|a| a.ready.load(SeqCst)) {
            let state = a.state()?;
            if file.is_none_or(|path| state["sessionFile"] == path) {
                let mut data = a.ask(json!({"type":"get_entries"}))?;
                if channel == "pi:session-usage" {
                    return Ok(crate::history::usage_rows(data["entries"].take()));
                }
                return self.tools.run(
                    "tree",
                    json!([a.file(), data["entries"].take(), data["leafId"].take()]),
                );
            }
        }
        let path = file
            .map(str::to_owned)
            .or_else(|| agent.and_then(|a| a.file()));
        let data = self.tools.run(channel, json!([path]))?;
        Ok(if channel == "pi:session-usage" {
            crate::history::usage_rows(data)
        } else {
            data
        })
    }
    fn edit_sessions(&self, channel: &str, args: &Value) -> Result<Value> {
        let _guard = self.switch.lock().unwrap();
        if channel == "pi:rename-session" {
            let file = string(&args[0])?;
            if let Some(a) = self.find(Some(file)) {
                if a.ready.load(SeqCst) && a.switch_state()?["sessionFile"] == file {
                    a.ask(json!({"type":"set_session_name","name":string(&args[1])?.trim()}))?;
                    self.changed();
                    return Ok(Value::Null);
                }
            }
        } else {
            let files = args[0].as_array().context("Session paths required")?;
            for file in files {
                self.sessions.check(string(file)?, None)?;
            }
            let mut targets = Vec::new();
            for a in self.all() {
                if a.file().is_some_and(|p| files.iter().any(|v| v == &p)) {
                    ensure!(
                        a.confirmed_idle() && !self.pinned(&a),
                        "Wait for the current response to finish"
                    );
                    targets.push(a);
                }
            }
            for a in targets {
                self.remove(&a)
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
