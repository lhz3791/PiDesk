//! Native session registry. Only lifecycle mutations are serialized; ordinary
//! RPC calls, UI replies and abort must remain independent of a slow boot.
use crate::{
    backend::SessionBackend,
    harness::HarnessId,
    rpc::Rpc,
    runs::{Journal, Run},
    service::Events,
    tools::Tools,
};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};

pub struct Agent {
    pub(crate) key: Mutex<String>,
    pub harness: HarnessId,
    pub capabilities: Mutex<Value>,
    pub cwd: String,
    pub runtime: Value,
    pub approve: bool,
    pub path: Mutex<Option<String>>,
    pub backend: Mutex<Option<Arc<dyn SessionBackend>>>,
    pub last_stderr: Mutex<String>,
    pub run: Mutex<Run>,
    pub ready: AtomicBool,
    pub closed: AtomicBool,
    pub switching: AtomicBool,
    pub known_message_count: AtomicU64,
    pub generation: AtomicU64,
    pub touched: Mutex<Instant>,
}
impl Agent {
    #[cfg(test)]
    pub(crate) fn for_test(
        key: String,
        harness: HarnessId,
        cwd: String,
        runtime: Value,
        file: Option<String>,
    ) -> Arc<Self> {
        Arc::new(Self {
            key: Mutex::new(key),
            harness,
            capabilities: Mutex::new(crate::harness::capabilities_for(harness)),
            cwd,
            runtime,
            approve: true,
            path: Mutex::new(file),
            backend: Mutex::new(None),
            last_stderr: Mutex::default(),
            run: Mutex::default(),
            ready: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            switching: AtomicBool::new(false),
            known_message_count: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            touched: Mutex::new(Instant::now()),
        })
    }
    pub fn key(&self) -> String {
        self.key.lock().unwrap().clone()
    }
    pub(crate) fn set_key(&self, next: String) {
        *self.key.lock().unwrap() = next;
    }
    pub fn file(&self) -> Option<String> {
        self.path.lock().unwrap().clone()
    }
    pub fn backend(&self) -> Result<Arc<dyn SessionBackend>> {
        self.backend
            .lock()
            .unwrap()
            .clone()
            .context("agent is not running")
    }
    pub fn has_backend(&self) -> bool {
        self.backend.lock().unwrap().is_some()
    }
    pub fn client(&self) -> Result<Arc<Rpc>> {
        let backend = self.backend()?;
        backend
            .pi_rpc()
            .cloned()
            .context("session is not backed by pi rpc")
    }
    pub fn ask(&self, cmd: Value) -> Result<Value> {
        self.client()?.request(cmd)
    }
    pub fn state(&self) -> Result<Value> {
        let state = self.backend()?.state()?;
        Ok(self.track_path(state))
    }
    // Lifecycle callers hold the switch lock. A running agent must not get
    // the full cold-start timeout just to answer a metadata query.
    pub fn switch_state(&self) -> Result<Value> {
        Ok(self.track_path(self.backend()?.probe_state()?))
    }
    fn track_path(&self, state: Value) -> Value {
        if let Some(file) = state["sessionFile"].as_str() {
            *self.path.lock().unwrap() = Some(file.to_owned())
        }
        if let Some(count) = state["messageCount"].as_u64() {
            self.known_message_count.store(count, SeqCst);
        }
        state
    }
    pub fn tag(&self, v: &mut Value) {
        let key = self.key();
        let path = self.file();
        Self::tag_with(v, &key, path.as_deref());
    }
    pub fn tag_with(v: &mut Value, key: &str, path: Option<&str>) {
        v["sessionKey"] = json!(key);
        if let Some(path) = path {
            v["sessionPath"] = json!(path)
        }
    }
    pub fn status(&self, status: &str) -> Value {
        let mut v = json!({
            "status": status,
            "connection": {"kind": "local"},
            "cwd": self.cwd,
            "runtime": self.runtime,
            "harnessId": self.harness.as_str(),
            "capabilities": self.capabilities.lock().unwrap().clone(),
        });
        self.tag(&mut v);
        v
    }
    pub fn describe(&self) -> Result<Value> {
        if !self.ready.load(SeqCst) {
            let mut v = self.status("starting");
            v["dormant"] = json!(!self.has_backend());
            return Ok(v);
        }
        let state = self.switch_state()?;
        let mut reply = self.status("ready");
        reply["state"] = state;
        Ok(reply)
    }
    pub fn busy(&self) -> bool {
        self.run.lock().unwrap().busy()
    }
    // A missing state is not evidence of idleness. In particular, automatic
    // compaction can run after the stream has already settled.
    pub fn confirmed_idle(&self) -> bool {
        if self.busy() || self.switching.load(SeqCst) {
            return false;
        }
        if !self.has_backend() {
            return true;
        }
        self.ready.load(SeqCst)
            && self
                .backend()
                .is_ok_and(|b| b.probe_state().is_ok_and(|s| idle(&s)))
            && !self.busy()
            && !self.switching.load(SeqCst)
    }
    pub fn touch(&self) {
        *self.touched.lock().unwrap() = Instant::now()
    }
    pub fn holds_session_lock(&self, session_ref: &str) -> bool {
        self.backend()
            .is_ok_and(|b| b.holds_session_lock(session_ref))
    }
    pub fn stop(&self) {
        self.closed.store(true, SeqCst);
        self.ready.store(false, SeqCst);
        let old = self.backend.lock().unwrap().take();
        if let Some(backend) = old {
            backend.stop()
        }
    }
}
#[derive(Default)]
pub(crate) struct Book {
    pub(crate) active: String,
    pub(crate) pinned: HashSet<String>,
    pub(crate) remote_pinned: HashMap<String, HashSet<String>>,
    pub(crate) list: HashMap<String, Arc<Agent>>,
}
type StopWaiter = (Arc<Agent>, Arc<(Mutex<bool>, Condvar)>);

pub struct Agents {
    pub(crate) book: Mutex<Book>,
    pub(crate) stopping: Mutex<Vec<StopWaiter>>,
    pub switch: Mutex<()>,
    pub events: Events,
    pub tools: Arc<Tools>,
    pub journal: Journal,
    pub sessions: crate::sessions::Sessions,
    pub(crate) standby: Arc<crate::acp_backend::Standby>,
    pub acp_sessions: Arc<crate::session_index::SessionIndex>,
    pub(crate) open_seq: AtomicU64,
    pub draining: AtomicBool,
    pub english: AtomicBool,
    pub resumed: AtomicBool,
    pub runtimes: Mutex<HashMap<String, Value>>,
}
impl Agents {
    pub fn new(events: Events, tools: Arc<Tools>) -> Arc<Self> {
        let journal = Journal::load(tools.profile.join("unfinished-runs.json"));
        let acp_sessions = Arc::new(crate::session_index::SessionIndex::load(
            tools.profile.join("acp-sessions.json"),
        ));
        Arc::new(Self {
            book: Mutex::default(),
            stopping: Mutex::default(),
            switch: Mutex::new(()),
            events,
            tools,
            journal,
            sessions: crate::sessions::Sessions::new(),
            acp_sessions,
            standby: Arc::default(),
            open_seq: AtomicU64::new(0),
            draining: AtomicBool::new(false),
            english: AtomicBool::new(false),
            resumed: AtomicBool::new(false),
            runtimes: Mutex::default(),
        })
    }
    pub fn all(&self) -> Vec<Arc<Agent>> {
        self.book.lock().unwrap().list.values().cloned().collect()
    }
    pub fn active(&self) -> Option<Arc<Agent>> {
        let b = self.book.lock().unwrap();
        b.list.get(&b.active).cloned()
    }
    pub fn find(&self, file: Option<&str>) -> Option<Arc<Agent>> {
        match file {
            Some(path) => self
                .all()
                .into_iter()
                .find(|a| a.file().as_deref() == Some(path)),
            None => self.active(),
        }
    }
    pub fn is_active(&self, a: &Agent) -> bool {
        // A manual restart keeps the session key. A pending action holding the
        // retired child must fail the identity check after acquiring the lock.
        self.active()
            .is_some_and(|active| std::ptr::eq(active.as_ref(), a))
    }
    pub fn resolve_target(&self, key: Option<&str>) -> Result<Arc<Agent>> {
        let Some(k) = key.filter(|s| !s.is_empty()) else {
            return self.active().context("agent is not running");
        };
        let book = self.book.lock().unwrap();
        let agent = book.list.get(k).context("Session is not open")?;
        anyhow::ensure!(
            !agent.closed.load(SeqCst) && !agent.switching.load(SeqCst) && agent.key() == k,
            "Session changed"
        );
        Ok(agent.clone())
    }
    pub fn target_ok(&self, a: &Agent, targeted: bool) -> bool {
        if !targeted {
            return self.is_active(a);
        }
        let key = a.key();
        !a.closed.load(SeqCst)
            && !a.switching.load(SeqCst)
            && self
                .book
                .lock()
                .unwrap()
                .list
                .get(&key)
                .is_some_and(|cur| std::ptr::eq(cur.as_ref(), a))
    }
    pub fn pinned(&self, a: &Agent) -> bool {
        let key = a.key();
        let book = self.book.lock().unwrap();
        book.pinned.contains(&key) || book.remote_pinned.values().any(|s| s.contains(&key))
    }
    pub fn pin_remote(&self, conn_id: &str, key: &str) {
        let mut book = self.book.lock().unwrap();
        if book.list.contains_key(key) {
            book.remote_pinned
                .entry(conn_id.to_owned())
                .or_default()
                .insert(key.to_owned());
        }
    }
    pub fn unpin_remote(&self, conn_id: &str, key: &str) {
        let mut book = self.book.lock().unwrap();
        let mut remove_conn = false;
        if let Some(set) = book.remote_pinned.get_mut(conn_id) {
            set.remove(key);
            remove_conn = set.is_empty();
        }
        if remove_conn {
            book.remote_pinned.remove(conn_id);
        }
        if let Some(entry) = book.list.get(key) {
            entry.touch();
        }
    }
    pub fn release_remote(&self, conn_id: &str) {
        let mut book = self.book.lock().unwrap();
        if let Some(keys) = book.remote_pinned.remove(conn_id) {
            for k in keys {
                if let Some(entry) = book.list.get(&k) {
                    entry.touch();
                }
            }
        }
    }
    pub fn retain_remote(&self, conn_id: &str, keys: &Value, active: Option<&str>) {
        let mut book = self.book.lock().unwrap();
        let mut next: HashSet<_> = keys
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|k| k.as_str().map(str::to_owned))
            .collect();
        // Older phones send only split panes in keys. Their main view is a background
        // agent on the desktop, identified by the request's session key.
        if let Some(key) = active.filter(|key| book.list.contains_key(*key)) {
            next.insert(key.to_owned());
        }
        if let Some(prev) = book.remote_pinned.get(conn_id).cloned() {
            for k in prev.difference(&next) {
                if let Some(entry) = book.list.get(k) {
                    entry.touch();
                }
            }
        }
        if next.is_empty() {
            book.remote_pinned.remove(conn_id);
        } else {
            book.remote_pinned.insert(conn_id.to_owned(), next);
        }
    }
    pub fn retain(&self, keys: &Value) {
        let mut book = self.book.lock().unwrap();
        let next: HashSet<_> = keys
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|k| k.as_str().map(str::to_owned))
            .collect();
        for k in book.pinned.difference(&next) {
            if let Some(entry) = book.list.get(k) {
                entry.touch()
            }
        }
        book.pinned = next;
    }
    pub(crate) fn detach_for_stop_locked(&self, a: &Arc<Agent>) -> Arc<(Mutex<bool>, Condvar)> {
        let key = a.key();
        {
            let mut book = self.book.lock().unwrap();
            book.list.remove(&key);
            book.pinned.remove(&key);
            book.remote_pinned.values_mut().for_each(|s| {
                s.remove(&key);
            });
            book.remote_pinned.retain(|_, s| !s.is_empty());
            if book.active == key {
                book.active.clear();
            }
        }
        a.closed.store(true, SeqCst);
        a.ready.store(false, SeqCst);
        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        self.stopping
            .lock()
            .unwrap()
            .push((a.clone(), gate.clone()));
        gate
    }
    pub(crate) fn finish_detached_stop(&self, a: &Arc<Agent>, gate: &Arc<(Mutex<bool>, Condvar)>) {
        a.stop();
        self.journal.forget(a);
        self.events.emit("pi:status", a.status("stopped"));
        self.stopping
            .lock()
            .unwrap()
            .retain(|(entry, _)| !Arc::ptr_eq(entry, a));
        let (lock, cond) = gate.as_ref();
        *lock.lock().unwrap() = true;
        cond.notify_all();
    }
    pub(crate) fn has_idle_lock_holder(&self, target_ref: &str) -> bool {
        self.all().iter().any(|a| {
            a.holds_session_lock(target_ref)
                && !self.is_active(a)
                && !self.pinned(a)
                && !a.busy()
                && !a.switching.load(SeqCst)
                && a.confirmed_idle()
        })
    }
    pub(crate) fn wait_for_stopping(&self, target_ref: &str) -> bool {
        let gates: Vec<_> = self
            .stopping
            .lock()
            .unwrap()
            .iter()
            .filter(|(a, _)| {
                a.file().as_deref() == Some(target_ref) || a.holds_session_lock(target_ref)
            })
            .map(|(_, gate)| gate.clone())
            .collect();
        if gates.is_empty() {
            return false;
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        for gate in gates {
            let (lock, cond) = gate.as_ref();
            let mut done = lock.lock().unwrap();
            while !*done {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return true;
                }
                let (next, res) = cond.wait_timeout(done, remaining).unwrap();
                done = next;
                if res.timed_out() && !*done {
                    return true;
                }
            }
        }
        true
    }
    pub fn remove(&self, a: &Agent) {
        let key = a.key();
        {
            let mut book = self.book.lock().unwrap();
            book.list.remove(&key);
            book.pinned.remove(&key);
            book.remote_pinned.values_mut().for_each(|s| {
                s.remove(&key);
            });
            book.remote_pinned.retain(|_, s| !s.is_empty());
            if book.active == key {
                book.active.clear();
            }
        }
        a.stop();
        self.journal.forget(a);
        self.events.emit("pi:status", a.status("stopped"));
    }
}
pub fn idle(s: &Value) -> bool {
    s["isStreaming"] == false
        && s["isCompacting"] != true
        && (s["pendingMessageCount"].is_null() || s["pendingMessageCount"] == 0)
}
