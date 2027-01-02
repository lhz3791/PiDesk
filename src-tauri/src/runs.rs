//! Run events are recorded before forwarding, so a renderer reload cannot
//! lose the active flags, queues or a pending crash recovery.
mod live_replay;

use crate::{
    agent::{Agent, Agents},
    rpc::Incoming,
};
use anyhow::Result;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{atomic::Ordering::SeqCst, mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Run {
    live: live_replay::LiveReplay,
    pub streaming: bool,
    pub submitting: bool,
    pub compacting: bool,
    pub replaying: bool,
    pub dialogs: HashSet<String>,
    queue: Value,
    failed: bool,
    attempt: u32,
    retry: Option<Instant>,
    crashes: u32,
}
fn queued(q: &Value) -> bool {
    ["steering", "followUp"]
        .iter()
        .any(|k| q[k].as_array().is_some_and(|v| !v.is_empty()))
}
impl Run {
    pub(crate) fn live_replay(&self) -> Value {
        self.live.snapshot()
    }

    pub fn pause_retry(&mut self) {
        self.retry = None;
    }
    /// Clears run-activity flags after an explicit `abort` has been confirmed
    /// idle by pi, without touching blocking dialog or replay guards.
    pub fn clear_stopped(&mut self) {
        self.live.clear();
        self.streaming = false;
        self.compacting = false;
        self.submitting = false;
        self.failed = false;
        self.attempt = 0;
        self.retry = None;
        self.queue = Value::Null;
    }
    pub fn busy(&self) -> bool {
        self.streaming
            || self.compacting
            || self.submitting
            || self.replaying
            || self.retry.is_some()
            || !self.dialogs.is_empty()
            || queued(&self.queue)
    }
}
pub struct Journal {
    file: PathBuf,
    runs: Mutex<HashMap<String, Value>>,
}
impl Journal {
    pub fn load(file: PathBuf) -> Self {
        let rows: Vec<Value> = fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let runs = rows
            .into_iter()
            .filter_map(|v| Some((v["sessionPath"].as_str()?.to_owned(), v)))
            .collect();
        Self {
            file,
            runs: Mutex::new(runs),
        }
    }
    fn record(&self, path: &str, record: Option<Value>) {
        let mut runs = self.runs.lock().unwrap();
        match record {
            Some(v) => {
                runs.insert(path.into(), v);
            }
            None => {
                if runs.remove(path).is_none() {
                    return;
                }
            }
        }
        let Some(parent) = self.file.parent() else {
            return;
        };
        if let Ok(mut temp) = tempfile::NamedTempFile::new_in(parent) {
            if serde_json::to_writer(&mut temp, &runs.values().collect::<Vec<_>>()).is_ok() {
                let _ = temp.persist(&self.file);
            }
        }
    }
    pub fn forget(&self, a: &Agent) {
        if let Some(file) = a.file() {
            self.record(&file, None)
        }
    }
    fn snapshot(&self, a: &Agent, r: &Run) -> Option<(String, Option<Value>)> {
        if a.harness != crate::harness::HarnessId::Pi {
            return None;
        }
        let file = a.file()?;
        let running = r.streaming || r.retry.is_some();
        let record = (running || r.submitting || queued(&r.queue)).then(|| {
            json!({
                "connection":"local", "cwd":a.cwd, "sessionPath":file,
                "approveProject":a.approve, "streaming":running, "queued":r.queue
            })
        });
        Some((file, record))
    }
    fn apply(&self, entry: Option<(String, Option<Value>)>) {
        if let Some((file, record)) = entry {
            self.record(&file, record);
        }
    }
}
impl Agents {
    fn continuation(&self) -> &str {
        if self.english.load(SeqCst) {
            "continue"
        } else {
            "继续"
        }
    }
    pub fn cancel_retry(&self, a: &Agent) {
        let cancelled = {
            let mut run = a.run.lock().unwrap();
            run.attempt = 0;
            run.failed = false;
            run.retry.take().is_some().then(|| self.journal.snapshot(a, &run))
        };
        if let Some(entry) = cancelled {
            self.journal.apply(entry);
            let mut v = json!({"type":"auto_continue","cancelled":true,"attempt":0,"maxAttempts":0,"delayMs":0});
            a.tag(&mut v);
            self.events.emit("pi:event", json!([v]));
        }
    }
    pub fn submit(&self, a: &Agent, cmd: Value) -> Result<Value> {
        {
            let mut run = a.run.lock().unwrap();
            if self.draining.load(SeqCst) {
                run.submitting = false;
                anyhow::bail!("agent is stopping");
            }
            run.submitting = true;
        }
        let answer = match cmd["type"].as_str() {
            Some("prompt") => a.backend().and_then(|backend| backend.prompt(cmd)),
            Some("steer") => a.backend().and_then(|backend| backend.steer(cmd)),
            _ => a.ask(cmd),
        };
        let entry = {
            let mut run = a.run.lock().unwrap();
            if answer.as_ref().map_or(true, |v| {
                matches!(v["disposition"].as_str(), Some("handled" | "steered"))
            }) {
                run.submitting = false;
            }
            self.journal.snapshot(a, &run)
        };
        self.journal.apply(entry);
        answer
    }
    pub fn retry_due(self: &Arc<Self>) {
        let Ok(_guard) = self.switch.try_lock() else {
            return;
        };
        let Some(a) = self.active() else { return };
        let entry = {
            let mut r = a.run.lock().unwrap();
            if !r.retry.is_some_and(|t| Instant::now() >= t) {
                return;
            }
            r.retry = None;
            if r.busy() || self.draining.load(SeqCst) {
                (!self.draining.load(SeqCst)).then(|| self.journal.snapshot(&a, &r))
            } else {
                r.submitting = true;
                None
            }
        };
        drop(_guard);
        if let Some(snapshot) = entry {
            self.journal.apply(snapshot);
            return;
        }
        // Submit off the 1s maintenance thread so a slow compaction preflight
        // never blocks `reap()` or idle V8 GC hints.
        let host = self.clone();
        let prompt = self.continuation().to_owned();
        thread::spawn(move || {
            if let Err(e) = host.submit(&a, json!({"type":"prompt","message":prompt})) {
                host.report(&a, e.to_string())
            }
        });
    }
    fn report(&self, a: &Agent, line: String) {
        let mut v = json!({"line":line});
        a.tag(&mut v);
        self.events.emit("pi:stderr", v)
    }
    pub(crate) fn batch(&self, a: &Agent, records: Vec<Value>) {
        let key = a.key();
        let path = a.file();
        let mut out = Vec::with_capacity(records.len());
        for mut v in records {
            // A metadata read can finish just before this child is reassigned.
            if v["type"] == "config_options_changed"
                && v["sessionPath"].as_str().is_some_and(|source| Some(source) != path.as_deref())
            {
                continue;
            }
            Agent::tag_with(&mut v, &key, path.as_deref());
            // Alerts can outlive the process and its workspace listing.
            if matches!(
                v["type"].as_str(),
                Some("agent_start" | "agent_end" | "agent_settled")
            ) {
                v["cwd"] = json!(a.cwd);
            }
            let mut retry = None;
            let mut journal_update = None;
            match v["type"].as_str().unwrap_or_default() {
                "agent_start" => {
                    let mut r = a.run.lock().unwrap();
                    r.streaming = true;
                    r.submitting = false;
                    r.failed = false;
                    journal_update = Some(self.journal.snapshot(a, &r));
                }
                "message_update" if v["assistantMessageEvent"]["type"] == "error" => {
                    a.run.lock().unwrap().failed = true
                }
                "message_end" if v["message"]["role"] == "assistant" => {
                    a.known_message_count.fetch_add(1, SeqCst);
                    a.run.lock().unwrap().failed = v["message"]["stopReason"] == "error"
                }
                "compaction_start" => a.run.lock().unwrap().compacting = true,
                "compaction_end" => {
                    a.run.lock().unwrap().compacting = false;
                    a.touch();
                }
                "queue_update" => {
                    let mut r = a.run.lock().unwrap();
                    r.queue = json!({"steering":v["steering"],"followUp":v["followUp"]});
                    journal_update = Some(self.journal.snapshot(a, &r));
                }
                "agent_settled" => {
                    let active = self.is_active(a);
                    let mut r = a.run.lock().unwrap();
                    r.streaming = false;
                    r.submitting = false;
                    a.touch();
                    if a.harness == crate::harness::HarnessId::Pi
                        && r.failed
                        && v["aborted"] != true
                        && active
                        && !queued(&r.queue)
                        && !self.draining.load(SeqCst)
                        && r.attempt < 3
                    {
                        r.attempt += 1;
                        let ms = r.attempt * 2000;
                        r.retry = Some(Instant::now() + Duration::from_millis(ms.into()));
                        let mut event = json!({"type":"auto_continue","attempt":r.attempt,"maxAttempts":3,"delayMs":ms});
                        Agent::tag_with(&mut event, &key, path.as_deref());
                        retry = Some(event);
                    } else {
                        r.attempt = 0;
                        r.retry = None;
                    }
                    r.failed = false;
                    journal_update = Some(self.journal.snapshot(a, &r));
                }
                _ => {}
            }
            if let Some(snapshot) = journal_update {
                self.journal.apply(snapshot);
            }
            out.push(v);
            if let Some(event) = retry {
                out.push(event)
            }
        }
        for event in &mut out {
            self.events.history.event(event);
        }
        {
            let mut run = a.run.lock().unwrap();
            for event in &mut out {
                run.live.record(event);
            }
        }
        self.events.emit("pi:event", Value::Array(out));
    }
    pub fn receive(self: Arc<Self>, a: Arc<Agent>, generation: u64, rx: mpsc::Receiver<Incoming>) {
        let born = Instant::now();
        for item in rx {
            if a.closed.load(SeqCst) || a.generation.load(SeqCst) != generation {
                break;
            }
            match item {
                Incoming::Batch(records) => self.batch(&a, records),
                Incoming::Stderr(line) => self.report(&a, line),
                Incoming::Dialog(mut request) => {
                    if matches!(
                        request["method"].as_str(),
                        Some("select" | "confirm" | "input" | "editor" | "permission")
                    ) {
                        let Some(id) = request["id"].as_str() else {
                            continue;
                        };
                        let mut r = a.run.lock().unwrap();
                        if self.draining.load(SeqCst) {
                            drop(r);
                            if let Ok(backend) = a.backend() {
                                let _ = backend.reply_dialog(
                                    json!({"type":"extension_ui_response","id":id,"cancelled":true}),
                                );
                            }
                            continue;
                        }
                        r.dialogs.insert(id.into());
                    }
                    a.tag(&mut request);
                    request["cwd"] = json!(a.cwd);
                    self.events.emit("pi:extension-ui", request);
                }
                Incoming::Closed => {
                    if a.ready.swap(false, SeqCst) {
                        if a.harness == crate::harness::HarnessId::Pi {
                            self.recover(&a, born);
                        } else {
                            let _guard = self.switch.lock().unwrap();
                            let mut err = a.status("error");
                            err["message"] = json!(format!(
                                "{} exited unexpectedly.",
                                a.harness.display_name()
                            ));
                            if let Some(stderr) = a
                                .backend()
                                .ok()
                                .map(|b| b.stderr_tail())
                                .filter(|s| !s.trim().is_empty())
                            {
                                err["stderr"] = json!(stderr);
                            }
                            self.events.emit("pi:status", err);
                            self.remove(&a);
                        }
                    }
                    break;
                }
            }
        }
    }
    fn recover(self: &Arc<Self>, a: &Arc<Agent>, born: Instant) {
        let status = a.status("reconnecting");
        self.events.emit("pi:status", status);
        let mut streak = if born.elapsed().as_secs() >= 60 {
            0
        } else {
            a.run.lock().unwrap().crashes
        };
        let pending = a
            .file()
            .and_then(|path| self.journal.runs.lock().unwrap().get(&path).cloned());
        while streak < 3 {
            streak += 1;
            thread::sleep(Duration::from_secs(streak.into()));
            let guard = self.switch.lock().unwrap();
            if self.draining.load(SeqCst) || a.closed.load(SeqCst) || a.ready.load(SeqCst) {
                return;
            }
            if let Ok(rpc) = a.client() {
                rpc.stop()
            }
            *a.run.lock().unwrap() = Run {
                crashes: streak,
                ..Run::default()
            };
            if let Ok(status) = self.boot(a) {
                self.events.emit("pi:status", status);
                if let Some(run) = pending {
                    self.replay(a, &run, guard)
                }
                return;
            }
        }
        // Giving up: forget the interrupted run and drop the dead agent so the
        // next app launch does not replay a broken crash loop.
        self.journal.forget(a);
        self.remove(a);
        let mut status = a.status("error");
        status["message"] = json!(format!("{} process exited", a.harness.display_name()));
        self.events.emit("pi:status", status);
    }
    fn replay(&self, a: &Agent, run: &Value, guard: std::sync::MutexGuard<'_, ()>) {
        if self.draining.load(SeqCst) || !a.ready.load(SeqCst) || !a.confirmed_idle() {
            return;
        }
        // Reserve just this agent across the entire queue. A recovered prompt
        // can await minutes of compaction before its acknowledgement; unrelated
        // sessions must still be able to open and submit during that wait.
        a.run.lock().unwrap().replaying = true;
        drop(guard);
        let mut messages = ["steering", "followUp"]
            .into_iter()
            .flat_map(|k| run["queued"][k].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let first = if run["streaming"] == true {
            self.continuation()
        } else {
            messages.next().unwrap_or(self.continuation())
        };
        for (i, msg) in std::iter::once(first).chain(messages).enumerate() {
            let kind = if i == 0 { "prompt" } else { "follow_up" };
            if let Err(e) = self.submit(a, json!({"type":kind,"message":msg})) {
                self.report(a, format!("[auto-resume] {e}"));
                break;
            }
        }
        a.run.lock().unwrap().replaying = false;
    }
    pub fn resume(self: &Arc<Self>, roots: &[String]) -> Result<()> {
        if self.resumed.swap(true, SeqCst) {
            return Ok(());
        }
        let candidates = self.journal.runs.lock().unwrap().clone();
        for (file, run) in candidates {
            if file.starts_with("acp://") {
                self.journal.record(&file, None);
                continue;
            }
            let Some(cwd) = run["cwd"].as_str() else {
                continue;
            };
            if run["connection"] != "local"
                || !roots.iter().any(|root| root == cwd)
                || !Path::new(&file).is_file()
            {
                continue;
            }
            let list = self.sessions.list(cwd, false);
            let Some(summary) = list
                .as_array()
                .into_iter()
                .flatten()
                .find(|row| row["path"] == file)
            else {
                continue;
            };
            if summary["endedCleanly"] == true && !queued(&run["queued"]) {
                self.journal.record(&file, None);
                continue;
            }
            let Ok(status) = self.open(cwd, &run, true) else {
                continue;
            };
            if status["status"] == "ready" {
                self.events.emit("pi:status", status);
                if let Some(a) = self.find(Some(&file)) {
                    self.replay(&a, &run, self.switch.lock().unwrap())
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "runs_tests.rs"]
mod tests;
