//! Three-phase session open, idle-child claim, and stale-switch cancellation.
use crate::{
    agent::{idle, Agent, Agents},
    harness::{HarnessId, SessionRef},
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
    Arc, Condvar, Mutex,
};

pub(crate) struct OpenTarget<'a> {
    pub(crate) cwd: &'a str,
    pub(crate) file: Option<&'a str>,
    pub(crate) defer: bool,
    pub(crate) background: bool,
    pub(crate) seq: Option<u64>,
}

impl Agents {
    pub(crate) fn commit_active_locked(
        &self,
        a: &Arc<Agent>,
        previous: Option<Arc<Agent>>,
        cwd: &str,
    ) -> bool {
        let active_key = a.key();
        self.book.lock().unwrap().active = active_key.clone();
        let cwd_changed = previous.as_ref().is_none_or(|old| old.cwd != cwd);
        if let Some(old) =
            previous.filter(|old| old.key() != active_key && !old.closed.load(SeqCst))
        {
            old.touch();
            self.cancel_retry(&old);
            if !old.has_backend() {
                self.remove(&old);
            }
        }
        cwd_changed
    }

    pub fn remember_workspace_async(&self, cwd: &str) {
        let tools = self.tools.clone();
        let cwd_owned = cwd.to_owned();
        std::thread::spawn(move || {
            let _guard = tools.lock_writes();
            crate::settings::remember_workspace(&tools.profile, &cwd_owned);
        });
    }

    pub(crate) fn open_existing(
        self: &Arc<Self>,
        a: Arc<Agent>,
        previous: Option<Arc<Agent>>,
        target: OpenTarget<'_>,
    ) -> Result<Value> {
        let OpenTarget {
            cwd,
            file,
            defer,
            background,
            seq,
        } = target;
        let is_stale = |s: Option<u64>| s.is_some_and(|n| self.open_seq.load(SeqCst) != n);
        let ready = a.ready.load(SeqCst);
        let mut reply = if ready {
            a.describe()?
        } else if a.harness == HarnessId::Pi && defer && !background && !a.has_backend() {
            let mut v = a.describe()?;
            if let Some(path) = file {
                if let Ok(messages) = self.stored_messages(path) {
                    crate::transcript::attach_transcript_tail(&mut v, messages);
                }
            }
            v
        } else {
            match self.start(&a) {
                Ok(v) => v,
                Err(e) => {
                    let mut v = a.status("error");
                    v["message"] = json!(format!("{e:#}"));
                    return Ok(v);
                }
            }
        };
        a.touch();
        let mut cwd_changed = false;
        if !background {
            let _switch = self.switch.lock().unwrap();
            ensure!(!self.draining.load(SeqCst), "pi is stopping");
            ensure!(!is_stale(seq), "Session switch superseded");
            cwd_changed = self.commit_active_locked(&a, previous, cwd);
        }
        if cwd_changed {
            self.remember_workspace_async(cwd);
        }
        if !ready && !background && file.is_some() && a.ready.load(SeqCst) {
            if let Ok(messages) = self.live_tail(&a) {
                crate::transcript::attach_page(&mut reply, messages);
            }
        }
        Ok(reply)
    }

    pub fn open(self: &Arc<Self>, cwd: &str, options: &Value, background: bool) -> Result<Value> {
        self.open_with(cwd, options, background, |key, harness, cwd, file| {
            self.prepare_acp_agent(key, harness, cwd, file)
        })
    }

    pub(crate) fn open_with(
        self: &Arc<Self>,
        cwd: &str,
        options: &Value,
        background: bool,
        prepare_acp: impl FnOnce(String, HarnessId, &str, Option<&str>) -> Result<Arc<Agent>>,
    ) -> Result<Value> {
        static IDS: AtomicU64 = AtomicU64::new(1);
        let next_key = || format!("session-{}", IDS.fetch_add(1, SeqCst));
        let seq = (!background).then(|| self.open_seq.fetch_add(1, SeqCst) + 1);
        let is_stale = |s: Option<u64>| s.is_some_and(|n| self.open_seq.load(SeqCst) != n);
        let file = options["sessionPath"].as_str();
        let has_transcript = options["hasTranscript"] == true;
        let requested_harness = if let Some(path) = file {
            SessionRef::parse(path)?.harness
        } else if let Some(raw) = options["harnessId"].as_str() {
            HarnessId::parse(raw).context("Unsupported harness")?
        } else {
            HarnessId::Pi
        };
        if let Some(path) = file {
            if requested_harness == HarnessId::Pi {
                self.sessions.check(path, Some(cwd))?;
            } else if let Some(owner_cwd) = self.acp_sessions.cwd_of(path) {
                ensure!(owner_cwd == cwd, "Session belongs to another workspace");
            }
        }

        // Phase 1: short lock to check live/reusable agents or claim an idle child.
        enum Plan {
            Existing(Arc<Agent>, Option<Arc<Agent>>),
            Reuse(Arc<Agent>),
            StopThenSpawn(Arc<Agent>, Arc<(Mutex<bool>, Condvar)>, Option<Value>),
            Blocked(String),
            Spawn(Option<Value>),
        }
        let plan = {
            let _switch = self.switch.lock().unwrap();
            ensure!(!self.draining.load(SeqCst), "pi is stopping");
            ensure!(!is_stale(seq), "Session switch superseded");
            let previous = self.active();
            let mut existing = file.and_then(|f| self.find(Some(f)));
            if options["restart"] == true {
                let group: Vec<_> = self.all().into_iter().filter(|a| a.cwd == cwd).collect();
                ensure!(
                    group.iter().all(|a| a.confirmed_idle()),
                    "Wait for the current response to finish"
                );
                for a in group {
                    self.remove(&a)
                }
                existing = None;
                self.standby.invalidate();
                self.runtimes.lock().unwrap().remove(cwd);
            } else if file.is_none() {
                // Short-circuit populated sessions before issuing synchronous RPC probes.
                existing = self.all().into_iter().find(|a| {
                    a.cwd == cwd
                        && a.harness == requested_harness
                        && a.ready.load(SeqCst)
                        && !a.busy()
                        && !a.switching.load(SeqCst)
                        && !self.pinned(a)
                        && a.known_message_count.load(SeqCst) == 0
                        && a.switch_state()
                            .is_ok_and(|s| s["messageCount"] == 0 && idle(&s))
                });
            }
            if let Some(agent) = existing {
                ensure!(agent.cwd == cwd, "Session belongs to another workspace");
                Plan::Existing(agent, previous)
            } else {
                let lock_holder = file.and_then(|f| {
                    self.all()
                        .into_iter()
                        .find(|a| a.holds_session_lock(f))
                });
                let can_stop_holder = |holder: &Arc<Agent>| {
                    !self.is_active(holder)
                        && !self.pinned(holder)
                        && !holder.busy()
                        && !holder.switching.load(SeqCst)
                        && holder.confirmed_idle()
                };
                let is_reusable = |a: &Arc<Agent>| {
                    a.cwd == cwd
                        && a.harness == requested_harness
                        && a.ready.load(SeqCst)
                        && !a.busy()
                        && !a.switching.load(SeqCst)
                        && !self.pinned(a)
                };
                if let Some(holder) = lock_holder {
                    if !background
                        && options["restart"] != true
                        && options["defer"] != true
                        && is_reusable(&holder)
                    {
                        holder.switching.store(true, SeqCst);
                        Plan::Reuse(holder)
                    } else if can_stop_holder(&holder) {
                        let gate = self.detach_for_stop_locked(&holder);
                        Plan::StopThenSpawn(
                            holder,
                            gate,
                            self.runtimes.lock().unwrap().get(cwd).cloned(),
                        )
                    } else {
                        let native_id = file
                            .and_then(|f| SessionRef::parse(f).ok())
                            .map(|r| r.native_id)
                            .unwrap_or_default();
                        Plan::Blocked(format!("thread {native_id} already has an active writer"))
                    }
                } else if !background && options["restart"] != true && options["defer"] != true {
                    let candidate = previous
                        .as_ref()
                        .filter(|p| is_reusable(p))
                        .cloned()
                        .or_else(|| {
                            let mut idle_matches: Vec<_> =
                                self.all().into_iter().filter(|a| is_reusable(a)).collect();
                            idle_matches.sort_by_cached_key(|a| *a.touched.lock().unwrap());
                            idle_matches.pop()
                        });
                    if let Some(cand) = candidate {
                        cand.switching.store(true, SeqCst);
                        Plan::Reuse(cand)
                    } else {
                        Plan::Spawn(self.runtimes.lock().unwrap().get(cwd).cloned())
                    }
                } else {
                    Plan::Spawn(self.runtimes.lock().unwrap().get(cwd).cloned())
                }
            }
        };

        let mut released_internal_lock = false;
        let cached_runtime = match plan {
            Plan::Existing(a, previous) => {
                return self.open_existing(
                    a,
                    previous,
                    OpenTarget {
                        cwd,
                        file,
                        defer: options["defer"] == true,
                        background,
                        seq,
                    },
                );
            }
            Plan::Blocked(message) => {
                return Ok(json!({
                    "status": "error",
                    "message": message,
                    "connection": {"kind": "local"},
                    "cwd": cwd,
                }));
            }
            Plan::Reuse(cand) => {
                struct SwitchGuard<'a>(&'a AtomicBool);
                impl Drop for SwitchGuard<'_> {
                    fn drop(&mut self) {
                        self.0.store(false, SeqCst);
                    }
                }
                let guard = SwitchGuard(&cand.switching);
                if requested_harness == HarnessId::Codex {
                    if let Some(path) = file {
                        released_internal_lock |= self.wait_for_stopping(path);
                        ensure!(!is_stale(seq), "Session switch superseded");
                    }
                }
                let reused =
                    self.try_reuse_idle_unlocked(&cand, cwd, file, has_transcript, next_key, seq);
                drop(guard);
                if let Some(reply) = reused {
                    return reply;
                }
                if file.is_some_and(|f| cand.holds_session_lock(f)) {
                    let detached = {
                        let _switch = self.switch.lock().unwrap();
                        let still_live = self
                            .book
                            .lock()
                            .unwrap()
                            .list
                            .contains_key(&cand.key());
                        if still_live
                            && !self.pinned(&cand)
                            && !cand.busy()
                            && !cand.switching.load(SeqCst)
                            && (cand.closed.load(SeqCst) || cand.confirmed_idle())
                        {
                            Some(self.detach_for_stop_locked(&cand))
                        } else {
                            None
                        }
                    };
                    if let Some(gate) = detached {
                        self.finish_detached_stop(&cand, &gate);
                        released_internal_lock = true;
                    }
                }
                ensure!(!is_stale(seq), "Session switch superseded");
                self.runtimes.lock().unwrap().get(cwd).cloned()
            }
            Plan::StopThenSpawn(holder, gate, rt) => {
                self.finish_detached_stop(&holder, &gate);
                released_internal_lock = true;
                ensure!(!is_stale(seq), "Session switch superseded");
                rt
            }
            Plan::Spawn(rt) => rt,
        };

        // Phase 2: prepare and boot the new agent without holding `self.switch`.
        ensure!(!self.draining.load(SeqCst), "pi is stopping");
        ensure!(!is_stale(seq), "Session switch superseded");
        if requested_harness == HarnessId::Codex {
            if let Some(path) = file {
                released_internal_lock |= self.wait_for_stopping(path);
                ensure!(!is_stale(seq), "Session switch superseded");
            }
            #[cfg(windows)]
            if released_internal_lock {
                // Give Windows a brief moment to release the exited child's lock handle.
                std::thread::sleep(std::time::Duration::from_millis(100));
                ensure!(!is_stale(seq), "Session switch superseded");
            }
            #[cfg(not(windows))]
            let _ = released_internal_lock;
        }
        let key = next_key();
        let a = if requested_harness == HarnessId::Pi {
            self.prepare_agent(key, cwd, file, options["approveProject"] != false, cached_runtime)?
        } else {
            prepare_acp(key, requested_harness, cwd, file)?
        };
        let result = (|| -> Result<Value> {
            if a.harness == HarnessId::Pi
                && options["defer"] == true
                && !background
                && !a.has_backend()
            {
                let mut v = a.describe()?;
                if let Some(path) = file {
                    crate::transcript::attach_transcript_tail(&mut v, self.stored_messages(path)?);
                }
                return Ok(v);
            }
            self.start(&a)
        })();
        let mut reply = match result {
            Ok(v) => v,
            Err(e) => {
                a.stop();
                let mut v = a.status("error");
                v["message"] = json!(format!("{e:#}"));
                return Ok(v);
            }
        };
        if is_stale(seq) {
            a.stop();
            anyhow::bail!("Session switch superseded");
        }

        // Phase 3: brief lock to publish the booted agent or dedup against a winner.
        let mut cwd_changed = false;
        let committed = {
            let _switch = self.switch.lock().unwrap();
            if self.draining.load(SeqCst) || is_stale(seq) {
                let msg = if self.draining.load(SeqCst) {
                    "pi is stopping"
                } else {
                    "Session switch superseded"
                };
                drop(_switch);
                a.stop();
                anyhow::bail!("{msg}");
            }
            let prev = self.active();
            if let Some(dup) = file.and_then(|f| self.find(Some(f))) {
                let dup_reply = dup.describe();
                if !background {
                    cwd_changed = self.commit_active_locked(&dup, prev, cwd);
                }
                drop(_switch);
                a.stop();
                if cwd_changed {
                    self.remember_workspace_async(cwd);
                }
                return dup_reply;
            }
            let active_key = a.key();
            self.book.lock().unwrap().list.insert(active_key, a.clone());
            if !background {
                cwd_changed = self.commit_active_locked(&a, prev, cwd);
            }
            a.touch();
            a.clone()
        };
        if !background && cwd_changed {
            self.remember_workspace_async(cwd);
        }
        let needs_transcript = if background {
            !has_transcript
        } else {
            file.is_some() && !(requested_harness == HarnessId::Pi && has_transcript)
        };
        if needs_transcript && committed.ready.load(SeqCst) {
            let expected_key = committed.key();
            if let Ok(messages) = self.live_tail(&committed) {
                if committed.harness != HarnessId::Pi || committed.key() == expected_key {
                    crate::transcript::attach_page(&mut reply, messages);
                }
            }
        }
        Ok(reply)
    }
}
