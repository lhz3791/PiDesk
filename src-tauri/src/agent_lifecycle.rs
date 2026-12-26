//! Lifecycle management for native `pi` agents: idle reuse, wake, background
//! reaping, extension dialog replies, and graceful shutdown.
use crate::{
    agent::{idle, Agent, Agents},
    runs::Run,
    string,
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{atomic::Ordering::SeqCst, Arc},
    thread,
    time::{Duration, Instant},
};

#[cfg(test)]
mod tests;

const WARM_HARNESS_GRACE: Duration = Duration::from_secs(120);

impl Agents {
    /// Reuses an idle live backend (`pi`, `codex app-server`, or ACP) in the
    /// same workspace outside `self.switch`, avoiding a cold subprocess restart.
    /// Assigns a fresh `sessionKey` so the renderer treats the target as a new
    /// transcript view instead of restoring the previous session's live buffer.
    pub(crate) fn try_reuse_idle_unlocked(
        &self,
        prev: &Arc<Agent>,
        cwd: &str,
        file: Option<&str>,
        has_transcript: bool,
        next_id: impl FnOnce() -> String,
        seq: Option<u64>,
    ) -> Option<Result<Value>> {
        if prev.cwd != cwd
            || !prev.ready.load(SeqCst)
            || prev.busy()
            || self.pinned(prev)
            || !prev.switch_state().is_ok_and(|s| idle(&s))
        {
            return None;
        }
        let old_key = prev.key();
        let old_path = prev.file();
        let (state, transcript) = if prev.harness == crate::harness::HarnessId::Pi {
            let cmd = match file {
                Some(path) => json!({"type": "switch_session", "sessionPath": path}),
                None => json!({"type": "new_session"}),
            };
            let answer = prev.ask(cmd).ok()?;
            if answer["cancelled"] == true {
                return None;
            }
            *prev.path.lock().unwrap() = file.map(str::to_owned);
            *prev.run.lock().unwrap() = Run::default();
            let (state_res, msgs_res) = thread::scope(|scope| {
                // A cached Pi view refreshes its live page by the new key after activation.
                let msgs_handle = (file.is_some() && !has_transcript)
                    .then(|| scope.spawn(|| self.live_tail(prev)));
                let state_res = prev.state();
                let msgs_res = msgs_handle.and_then(|h| h.join().ok()).and_then(Result::ok);
                (state_res, msgs_res)
            });
            let Ok(state) = state_res else {
                return None;
            };
            (state, msgs_res)
        } else {
            let backend = prev.backend().ok()?;
            let native_id = match file {
                Some(raw) => Some(crate::harness::SessionRef::parse(raw).ok()?.native_id),
                None => None,
            };
            let switched = match backend.switch_session(native_id.as_deref()) {
                Ok(Some(info)) => info,
                Ok(None) => return None,
                Err(err) => {
                    // `switch_session` resets the projector/thread slot before issuing RPCs,
                    // so always retire the dirtied child cleanly instead of leaving it in `book`.
                    let gate = {
                        let _switch = self.switch.lock().unwrap();
                        self.detach_for_stop_locked(prev)
                    };
                    self.finish_detached_stop(prev, &gate);
                    if prev.harness == crate::harness::HarnessId::Codex
                        && crate::codex_backend::is_writer_lock_error(&err)
                        && file.is_none_or(|f| !self.has_idle_lock_holder(f))
                    {
                        let mut status = prev.status("error");
                        status["message"] = json!(format!("{err:#}"));
                        return Some(Ok(status));
                    }
                    return None;
                }
            };
            *prev.path.lock().unwrap() = Some(switched.session_ref);
            *prev.capabilities.lock().unwrap() = switched.capabilities;
            *prev.run.lock().unwrap() = Run::default();
            let Ok(state) = prev.state() else {
                return None;
            };
            let msgs = file.is_some().then(|| self.live_tail(prev).ok()).flatten();
            (state, msgs)
        };

        let new_key = next_id();
        let is_stale;
        {
            let _switch = self.switch.lock().unwrap();
            is_stale = seq.is_some_and(|n| self.open_seq.load(SeqCst) != n);
            let mut book = self.book.lock().unwrap();
            book.list.remove(&old_key);
            prev.set_key(new_key.clone());
            book.list.insert(new_key.clone(), prev.clone());
            if !is_stale && !self.draining.load(SeqCst) {
                // Start the outgoing harness's idle grace when the user leaves
                // it, even when switching into a reused background child.
                if let Some(outgoing) = book.list.get(&book.active) {
                    outgoing.touch();
                }
                book.active = new_key;
            }
        }
        prev.touch();
        // Tell the renderer the old session key is retired; its path-keyed cache
        // preserves rendered messages without keeping the old live buffer.
        let mut stopped = json!({"status":"stopped","retired":true,"connection":{"kind":"local"},"cwd":prev.cwd,"runtime":prev.runtime});
        Agent::tag_with(&mut stopped, &old_key, old_path.as_deref());
        self.events.emit("pi:status", stopped);

        if is_stale {
            return Some(Err(anyhow::anyhow!("Session switch superseded")));
        }

        let mut reply = prev.status("ready");
        if let Some(cfg) = state.get("configOptions") {
            reply["configOptions"] = cfg.clone();
        }
        reply["state"] = state;
        if let Some(messages) = transcript {
            crate::transcript::attach_page(&mut reply, messages);
        }
        Some(Ok(reply))
    }

    pub fn restart_agent(self: &Arc<Self>, key: &str) -> Result<Value> {
        self.restart_agent_with(key, |harness, cwd, file| {
            self.prepare_acp_agent(key.to_owned(), harness, cwd, file)
        })
    }

    pub(crate) fn restart_agent_with(
        self: &Arc<Self>,
        key: &str,
        prepare_acp: impl FnOnce(crate::harness::HarnessId, &str, Option<&str>) -> Result<Arc<Agent>>,
    ) -> Result<Value> {
        let _guard = self.switch.lock().unwrap();
        ensure!(!self.draining.load(SeqCst), "agent is stopping");
        let old = self.active().context("agent is not running")?;
        ensure!(old.key() == key, "Session changed");
        ensure!(!old.busy(), "Session is busy");
        let state = if old.ready.load(SeqCst) {
            let state = old.switch_state()?;
            ensure!(idle(&state), "Session is busy");
            Some(state)
        } else {
            ensure!(!old.has_backend(), "Session is loading");
            None
        };
        let mut file = old.file();
        let next = if old.harness == crate::harness::HarnessId::Pi {
            // pi reserves a filename before saving the first message. Only a blank
            // session can safely start without an existing file.
            if let Some(path) = &file {
                self.sessions.check(path, Some(&old.cwd))?;
                if !Path::new(path).try_exists()? {
                    ensure!(state.is_some(), "Session file is missing");
                    file = None;
                }
            }
            if let Some(state) = state {
                ensure!(
                    file.is_some() || state["messageCount"] == 0,
                    "Session is not saved"
                );
            }
            // Resolve the CLI and project trust again before retiring the old child.
            // The key stays with this session, including its draft and split pane.
            self.prepare_agent(key.to_owned(), &old.cwd, file.as_deref(), true, None)?
        } else {
            if state.as_ref().is_some_and(|s| s["messageCount"] == 0) {
                file = None;
            }
            prepare_acp(old.harness, &old.cwd, file.as_deref())?
        };
        ensure!(old.confirmed_idle(), "Session is busy");
        self.standby.invalidate();
        old.stop();
        self.book
            .lock()
            .unwrap()
            .list
            .insert(key.to_owned(), next.clone());
        Ok(self.boot(&next).unwrap_or_else(|error| {
            if next.harness != crate::harness::HarnessId::Pi {
                let mut book = self.book.lock().unwrap();
                book.list.remove(key);
                if book.active == key {
                    book.active.clear();
                }
            }
            let mut status = next.status("error");
            status["message"] = json!(format!("{error:#}"));
            status
        }))
    }

    pub fn wake(self: &Arc<Self>) -> Result<bool> {
        let _guard = self.switch.lock().unwrap();
        let Some(a) = self.active() else {
            return Ok(false);
        };
        if a.has_backend() {
            return Ok(false);
        }
        let status = self.start(&a).unwrap_or_else(|e| {
            let mut v = a.status("error");
            v["message"] = json!(e.to_string());
            v
        });
        self.events.emit("pi:status", status);
        Ok(true)
    }

    pub fn reap(&self) {
        let pressured = self.book.lock().unwrap().list.len() >= 6;
        self.standby.reap(pressured);
        let mut to_stop = Vec::new();
        {
            let Ok(_guard) = self.switch.try_lock() else {
                return;
            };
            let active = self.active();
            let mut list = self.all();
            list.sort_by_cached_key(|a| *a.touched.lock().unwrap());
            let mut live = list.len();
            let pressured = live > 6;
            // Last in touch order wins. Keep warm:
            // - the most recent idle agent per other harness in the same workspace
            // - one recent idle agent of the same harness in the same workspace
            // - one recent idle agent from another workspace when under the cap
            let mut warm_same_cwd: HashMap<_, _> = HashMap::new();
            let mut warm_other_cwd: Option<usize> = None;
            if !pressured {
                for (i, a) in list.iter().enumerate() {
                    if self.is_active(a)
                        || self.pinned(a)
                        || !a.ready.load(SeqCst)
                        || a.busy()
                        || a.switching.load(SeqCst)
                    {
                        continue;
                    }
                    if active.as_ref().is_some_and(|cur| cur.cwd == a.cwd) {
                        warm_same_cwd.insert(a.harness, i);
                    } else if active.as_ref().is_some_and(|cur| cur.cwd != a.cwd) {
                        warm_other_cwd = Some(i);
                    }
                }
            }
            for (i, a) in list.into_iter().enumerate() {
                if self.is_active(&a)
                    || self.pinned(&a)
                    || !a.ready.load(SeqCst)
                    || a.busy()
                    || a.switching.load(SeqCst)
                {
                    continue;
                }
                let grace = if live > 6 {
                    Duration::from_secs(2)
                } else if warm_same_cwd.get(&a.harness) == Some(&i) || warm_other_cwd == Some(i) {
                    WARM_HARNESS_GRACE
                } else {
                    Duration::from_secs(30)
                };
                if a.touched.lock().unwrap().elapsed() < grace {
                    continue;
                }
                if a.confirmed_idle() && !self.pinned(&a) {
                    // Detach under lock, then stop the OS process after releasing `self.switch`
                    // so a 1.5s shutdown wait never blocks prompt submission or session opens.
                    let gate = self.detach_for_stop_locked(&a);
                    to_stop.push((a, gate));
                    live -= 1;
                } else {
                    a.touch();
                }
            }
        }
        for (a, gate) in to_stop {
            self.finish_detached_stop(&a, &gate);
        }
    }

    pub fn reply_dialog(&self, mut response: Value) -> Result<()> {
        ensure!(
            response["type"] == "extension_ui_response",
            "Invalid dialog response"
        );
        let key = response.as_object_mut().unwrap().remove("sessionKey");
        let a = match key {
            Some(k) => self.book.lock().unwrap().list.get(string(&k)?).cloned(),
            None => self.active(),
        };
        let Some(a) = a else { bail!("Unknown session") };
        a.run
            .lock()
            .unwrap()
            .dialogs
            .remove(string(&response["id"])?);
        a.backend()?.reply_dialog(response)
    }

    pub fn shutdown(&self) {
        self.draining.store(true, SeqCst);
        self.standby.reap(true);
        // Bound the wait so `RunEvent::Exit` on the GTK main thread cannot
        // deadlock if a lifecycle call is stuck waiting on an RPC reply;
        // stopping the child processes below unblocks those requests promptly.
        let lock_deadline = Instant::now() + Duration::from_millis(500);
        let _guard = loop {
            if let Ok(guard) = self.switch.try_lock() {
                break Some(guard);
            }
            if Instant::now() >= lock_deadline {
                break None;
            }
            thread::sleep(Duration::from_millis(20));
        };
        let agents = self.all();
        for a in &agents {
            // The retry timer is no longer running. Leave any pending retry
            // in the journal for next launch rather than waiting forever.
            a.run.lock().unwrap().pause_retry();
            let dialogs = std::mem::take(&mut a.run.lock().unwrap().dialogs);
            for id in dialogs {
                if let Ok(backend) = a.backend() {
                    let _ = backend.reply_dialog(
                        json!({"type":"extension_ui_response","id":id,"cancelled":true}),
                    );
                }
            }
        }
        // Wait briefly for in-flight runs to settle, but never hang app exit
        // indefinitely if a child process or queue is wedged.
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline
            && agents
                .iter()
                .any(|a| a.busy() && a.backend().is_ok_and(|b| !b.ended()))
        {
            thread::sleep(Duration::from_millis(200));
        }
        let handles: Vec<_> = agents
            .into_iter()
            .map(|a| thread::spawn(move || a.stop()))
            .collect();
        for handle in handles {
            let _ = handle.join();
        }
    }
}
