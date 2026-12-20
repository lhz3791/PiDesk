//! Native session registry. Only lifecycle mutations are serialized; ordinary
//! RPC calls, UI replies and abort must remain independent of a slow boot.
use crate::{
    rpc::Rpc,
    runs::{Journal, Run},
    service::Events,
    tools::Tools,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Arc, Mutex,
    },
    thread,
    time::Instant,
};

pub struct Agent {
    key: Mutex<String>,
    pub cwd: String,
    pub runtime: Value,
    pub approve: bool,
    pub path: Mutex<Option<String>>,
    pub rpc: Mutex<Option<Arc<Rpc>>>,
    pub run: Mutex<Run>,
    pub ready: AtomicBool,
    pub closed: AtomicBool,
    pub generation: AtomicU64,
    pub touched: Mutex<Instant>,
}
impl Agent {
    pub fn key(&self) -> String {
        self.key.lock().unwrap().clone()
    }
    pub(crate) fn set_key(&self, next: String) {
        *self.key.lock().unwrap() = next;
    }
    pub fn file(&self) -> Option<String> {
        self.path.lock().unwrap().clone()
    }
    pub fn client(&self) -> Result<Arc<Rpc>> {
        self.rpc
            .lock()
            .unwrap()
            .clone()
            .context("pi is not running")
    }
    pub fn ask(&self, cmd: Value) -> Result<Value> {
        self.client()?.request(cmd)
    }
    pub fn state(&self) -> Result<Value> {
        let state = self.ask(json!({"type":"get_state"}))?;
        Ok(self.track_path(state))
    }
    // Lifecycle callers hold the switch lock. A running agent must not get
    // the full cold-start timeout just to answer a metadata query.
    pub fn switch_state(&self) -> Result<Value> {
        Ok(self.track_path(self.client()?.probe()?))
    }
    fn track_path(&self, state: Value) -> Value {
        if let Some(file) = state["sessionFile"].as_str() {
            *self.path.lock().unwrap() = Some(file.to_owned())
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
        let mut v = json!({"status":status,"connection":{"kind":"local"},"cwd":self.cwd,"runtime":self.runtime});
        self.tag(&mut v);
        v
    }
    pub fn describe(&self) -> Result<Value> {
        if !self.ready.load(SeqCst) {
            let mut v = self.status("starting");
            v["dormant"] = json!(self.rpc.lock().unwrap().is_none());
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
        if self.busy() {
            return false;
        }
        if self.rpc.lock().unwrap().is_none() {
            return true;
        }
        self.ready.load(SeqCst)
            && self
                .client()
                .is_ok_and(|r| r.probe().is_ok_and(|s| idle(&s)))
            && !self.busy()
    }
    pub fn touch(&self) {
        *self.touched.lock().unwrap() = Instant::now()
    }
    pub fn stop(&self) {
        self.closed.store(true, SeqCst);
        self.ready.store(false, SeqCst);
        let old = self.rpc.lock().unwrap().take();
        if let Some(rpc) = old {
            rpc.stop()
        }
    }
}
#[derive(Default)]
pub(crate) struct Book {
    pub(crate) active: String,
    pub(crate) pinned: HashSet<String>,
    pub(crate) list: HashMap<String, Arc<Agent>>,
}
pub struct Agents {
    pub(crate) book: Mutex<Book>,
    pub switch: Mutex<()>,
    pub events: Events,
    pub tools: Arc<Tools>,
    pub journal: Journal,
    pub sessions: crate::sessions::Sessions,
    pub draining: AtomicBool,
    pub english: AtomicBool,
    pub resumed: AtomicBool,
    pub runtimes: Mutex<HashMap<String, Value>>,
}
impl Agents {
    pub fn new(events: Events, tools: Arc<Tools>) -> Arc<Self> {
        let journal = Journal::load(tools.profile.join("unfinished-runs.json"));
        Arc::new(Self {
            book: Mutex::default(),
            switch: Mutex::new(()),
            events,
            tools,
            journal,
            sessions: crate::sessions::Sessions::new(),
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
    pub fn pinned(&self, a: &Agent) -> bool {
        self.book.lock().unwrap().pinned.contains(&a.key())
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
    pub fn remove(&self, a: &Agent) {
        let key = a.key();
        {
            let mut book = self.book.lock().unwrap();
            book.list.remove(&key);
            book.pinned.remove(&key);
            if book.active == key {
                book.active.clear();
            }
        }
        a.stop();
        self.journal.forget(a);
        self.events.emit("pi:status", a.status("stopped"));
    }
    pub fn boot(self: &Arc<Self>, a: &Arc<Agent>) -> Result<Value> {
        ensure!(
            !a.closed.load(SeqCst) && !self.draining.load(SeqCst),
            "pi is stopping"
        );
        let generation = a.generation.fetch_add(1, SeqCst) + 1;
        let (rpc, rx) = Rpc::spawn(
            Path::new(&a.cwd),
            &a.runtime,
            a.approve,
            a.file().as_deref(),
            &self.tools,
        )?;
        *a.rpc.lock().unwrap() = Some(Arc::new(rpc));
        let agent = a.clone();
        let host = self.clone();
        thread::spawn(move || host.receive(agent, generation, rx));
        let state = match a.state() {
            Ok(state) => state,
            Err(e) => {
                let rpc = a.rpc.lock().unwrap().take();
                if let Some(rpc) = rpc {
                    rpc.stop();
                }
                return Err(e);
            }
        };
        a.ready.store(true, SeqCst);
        a.touch();
        let mut reply = a.status("ready");
        reply["state"] = state;
        Ok(reply)
    }
    pub(crate) fn start(self: &Arc<Self>, a: &Arc<Agent>) -> Result<Value> {
        match self.boot(a) {
            Ok(v) => Ok(v),
            Err(e) => {
                let Some(file) = a.file() else { return Err(e) };
                let stderr = a
                    .client()
                    .map(|rpc| rpc.stderr_tail())
                    .unwrap_or_default();
                let reason = format!("{e}\n{stderr}").to_lowercase();
                if !(reason.contains("not a valid") && reason.contains("session")) {
                    return Err(e);
                }
                if let Ok(rpc) = a.client() {
                    rpc.stop()
                }
                if self.tools.run("repair", json!([file, a.cwd]))?["repaired"] != true {
                    return Err(e);
                }
                self.boot(a)
            }
        }
    }
    pub(crate) fn prepare_agent(
        &self,
        key: String,
        cwd: &str,
        file: Option<&str>,
        allow_approval: bool,
        runtime: Option<Value>,
    ) -> Result<Arc<Agent>> {
        let info = self
            .tools
            .execute(json!({"channel":"prepare","args":[cwd],"runtime":runtime}))?;
        let runtime = info["runtime"].clone();
        self.runtimes
            .lock()
            .unwrap()
            .insert(cwd.to_owned(), runtime.clone());
        Ok(Arc::new(Agent {
            key: Mutex::new(key),
            cwd: cwd.to_owned(),
            runtime,
            approve: info["approve"] == true && allow_approval,
            path: Mutex::new(file.map(str::to_owned)),
            rpc: Mutex::new(None),
            run: Mutex::default(),
            ready: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            touched: Mutex::new(Instant::now()),
        }))
    }
    pub fn open(self: &Arc<Self>, cwd: &str, options: &Value, background: bool) -> Result<Value> {
        let _switch = self.switch.lock().unwrap();
        ensure!(!self.draining.load(SeqCst), "pi is stopping");
        static IDS: AtomicU64 = AtomicU64::new(1);
        let next_key = || format!("session-{}", IDS.fetch_add(1, SeqCst));
        let file = options["sessionPath"].as_str();
        if let Some(path) = file {
            self.sessions.check(path, Some(cwd))?;
        }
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
            self.runtimes.lock().unwrap().remove(cwd);
        } else if file.is_none() {
            // An untouched session has no file to reopen. Keep a single blank
            // per workspace while the user moves between conversations.
            existing = self.all().into_iter().find(|a| {
                a.cwd == cwd
                    && a.ready.load(SeqCst)
                    && !a.busy()
                    && !self.pinned(a)
                    && a.switch_state()
                        .is_ok_and(|s| s["messageCount"] == 0 && idle(&s))
            });
        }
        if let Some(agent) = &existing {
            ensure!(agent.cwd == cwd, "Session belongs to another workspace");
        }
        // Fast path: reuse an idle live `pi` process in the same workspace
        // instead of cold-spawning Node + every MCP server on session switch or new session.
        if existing.is_none() && !background && options["restart"] != true && options["defer"] != true {
            if let Some(prev) = previous.as_ref() {
                if let Some(reply) = self.try_reuse_idle(prev, cwd, file, next_key) {
                    return Ok(reply);
                }
            }
        }
        let fresh = existing.is_none();
        let a = if let Some(a) = existing {
            a
        } else {
            let runtime = self.runtimes.lock().unwrap().get(cwd).cloned();
            let key = next_key();
            let a = self.prepare_agent(
                key.clone(),
                cwd,
                file,
                options["approveProject"] != false,
                runtime,
            )?;
            self.book.lock().unwrap().list.insert(key, a.clone());
            a
        };
        let result = (|| -> Result<Value> {
            if a.ready.load(SeqCst) {
                return a.describe();
            }
            // A blank launch has no session file until pi boots. Reserve its
            // identity now so early drafts and attachments survive the wake.
            if options["defer"] == true && !background && a.client().is_err() {
                let mut v = a.describe()?;
                if let Some(path) = file {
                    v["transcript"] = self.stored_messages(path)?;
                }
                return Ok(v);
            }
            self.start(&a)
        })();
        let mut reply = match result {
            Ok(v) => v,
            Err(e) => {
                if fresh {
                    self.book.lock().unwrap().list.remove(&a.key());
                    a.stop();
                }
                let mut v = a.status("error");
                v["message"] = json!(format!("{e:#}"));
                return Ok(v);
            }
        };
        a.touch();
        if !background {
            let active_key = a.key();
            self.book.lock().unwrap().active = active_key.clone();
            let previous_cwd_changed = previous.as_ref().is_none_or(|old| old.cwd != cwd);
            if let Some(old) = previous.filter(|old| old.key() != active_key && !old.closed.load(SeqCst)) {
                old.touch();
                self.cancel_retry(&old);
                if old.rpc.lock().unwrap().is_none() {
                    self.remove(&old)
                }
            }
            if previous_cwd_changed {
                let _ = self.tools.run("remember", json!([cwd]));
            }
        }
        let needs_transcript = if background {
            options["hasTranscript"] != true
        } else {
            fresh && file.is_some()
        };
        if needs_transcript && a.ready.load(SeqCst) {
            if let Ok(messages) = self.live_messages(&a) {
                reply["transcript"] = messages
            }
        }
        Ok(reply)
    }
}
pub fn idle(s: &Value) -> bool {
    s["isStreaming"] == false
        && s["isCompacting"] != true
        && (s["pendingMessageCount"].is_null() || s["pendingMessageCount"] == 0)
}
