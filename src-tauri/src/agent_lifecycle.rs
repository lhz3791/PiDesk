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
    path::Path,
    sync::{atomic::Ordering::SeqCst, Arc},
    thread,
    time::{Duration, Instant},
};

impl Agents {
    /// Reuses an idle live `pi` process in the same workspace via `switch_session`
    /// or `new_session` RPC, avoiding a cold Node + MCP server restart.
    /// Assigns a fresh `sessionKey` so the renderer treats the target as a new
    /// transcript view instead of restoring the previous session's snapshot.
    pub(crate) fn try_reuse_idle(
        &self,
        prev: &Arc<Agent>,
        cwd: &str,
        file: Option<&str>,
        next_id: impl FnOnce() -> String,
    ) -> Option<Value> {
        if prev.cwd != cwd
            || !prev.ready.load(SeqCst)
            || prev.busy()
            || self.pinned(prev)
            || !prev.switch_state().is_ok_and(|s| idle(&s))
        {
            return None;
        }
        let cmd = match file {
            Some(path) => json!({"type": "switch_session", "sessionPath": path}),
            None => json!({"type": "new_session"}),
        };
        let answer = prev.ask(cmd).ok()?;
        if answer["cancelled"] == true {
            return None;
        }
        let old_key = prev.key();
        let old_path = prev.file();
        *prev.path.lock().unwrap() = file.map(str::to_owned);
        *prev.run.lock().unwrap() = Run::default();
        let Ok(state) = prev.state() else {
            return None;
        };
        let new_key = next_id();
        {
            let mut book = self.book.lock().unwrap();
            book.list.remove(&old_key);
            prev.set_key(new_key.clone());
            book.list.insert(new_key.clone(), prev.clone());
            book.active = new_key;
        }
        prev.touch();
        // Tell the renderer the old session key is retired so its snapshot is freed.
        let mut stopped = json!({"status":"stopped","connection":{"kind":"local"},"cwd":prev.cwd,"runtime":prev.runtime});
        Agent::tag_with(&mut stopped, &old_key, old_path.as_deref());
        self.events.emit("pi:status", stopped);

        let mut reply = prev.status("ready");
        reply["state"] = state;
        if file.is_some() {
            if let Ok(messages) = self.live_messages(prev) {
                reply["transcript"] = messages;
            }
        }
        Some(reply)
    }

    pub fn restart_agent(self: &Arc<Self>, key: &str) -> Result<Value> {
        let _guard = self.switch.lock().unwrap();
        ensure!(!self.draining.load(SeqCst), "pi is stopping");
        let old = self.active().context("pi is not running")?;
        ensure!(old.key() == key, "Session changed");
        ensure!(!old.busy(), "Session is busy");
        let state = if old.ready.load(SeqCst) {
            let state = old.switch_state()?;
            ensure!(idle(&state), "Session is busy");
            Some(state)
        } else {
            ensure!(old.client().is_err(), "Session is loading");
            None
        };
        // pi reserves a filename before saving the first message. Only a blank
        // session can safely start without an existing file.
        let mut file = old.file();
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
        let next = self.prepare_agent(key.to_owned(), &old.cwd, file.as_deref(), true, None)?;
        ensure!(old.confirmed_idle(), "Session is busy");
        old.stop();
        self.book
            .lock()
            .unwrap()
            .list
            .insert(key.to_owned(), next.clone());
        Ok(self.boot(&next).unwrap_or_else(|error| {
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
        if a.client().is_ok() {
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
        let mut to_stop = Vec::new();
        {
            let Ok(_guard) = self.switch.try_lock() else {
                return;
            };
            let active = self.active();
            let mut list = self.all();
            list.sort_by_key(|a| *a.touched.lock().unwrap());
            let mut live = list.len();
            for a in list {
                if self.is_active(&a) || self.pinned(&a) || !a.ready.load(SeqCst) || a.busy() {
                    continue;
                }
                let grace = if active.as_ref().is_some_and(|x| x.cwd != a.cwd) || live > 4 {
                    2
                } else {
                    15
                };
                if a.touched.lock().unwrap().elapsed() < Duration::from_secs(grace) {
                    continue;
                }
                if a.confirmed_idle() && !self.pinned(&a) {
                    // Detach under lock, then stop the OS process after releasing `self.switch`
                    // so a 1.5s shutdown wait never blocks prompt submission or session opens.
                    let key = a.key();
                    {
                        let mut book = self.book.lock().unwrap();
                        book.list.remove(&key);
                        book.pinned.remove(&key);
                        if book.active == key {
                            book.active.clear();
                        }
                    }
                    a.closed.store(true, SeqCst);
                    a.ready.store(false, SeqCst);
                    to_stop.push(a);
                    live -= 1;
                } else {
                    a.touch();
                }
            }
        }
        for a in to_stop {
            a.stop();
            self.journal.forget(&a);
            self.events.emit("pi:status", a.status("stopped"));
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
        a.client()?.send(response)
    }

    pub fn shutdown(&self) {
        self.draining.store(true, SeqCst);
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
                if let Ok(client) = a.client() {
                    let _ = client
                        .send(json!({"type":"extension_ui_response","id":id,"cancelled":true}));
                }
            }
        }
        // Wait briefly for in-flight runs to settle, but never hang app exit
        // indefinitely if a child process or queue is wedged.
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline
            && agents
                .iter()
                .any(|a| a.busy() && a.client().is_ok_and(|r| !r.ended()))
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
