//! Backend boot, startup repair, and agent preparation helpers for `Agents`.
use crate::{
    agent::{Agent, Agents},
    backend::SessionBackend,
    harness::{capabilities_for, capabilities_for_protocol, HarnessId, SessionRef},
    pi_backend::PiBackend,
    rpc::Rpc,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Arc, Mutex,
    },
    thread,
    time::Instant,
};

impl Agents {
    pub(crate) fn reserve_opencode(
        &self,
        harness: HarnessId,
        cwd: &str,
    ) -> Option<crate::acp_backend::Reservation> {
        if !cfg!(windows) || harness != HarnessId::OpenCode {
            return None;
        }
        let ticket = self.standby.reserve();
        let book = self.book.lock().unwrap();
        if self.draining.load(SeqCst)
            || book.list.len() >= 6
            || book
                .list
                .values()
                .any(|a| a.cwd == cwd && a.harness == harness)
        {
            return None;
        }
        Some(ticket)
    }

    pub fn boot(self: &Arc<Self>, a: &Arc<Agent>) -> Result<Value> {
        ensure!(
            !a.closed.load(SeqCst) && !self.draining.load(SeqCst),
            "agent is stopping"
        );
        let generation = a.generation.fetch_add(1, SeqCst) + 1;
        let (backend, rx): (Arc<dyn SessionBackend>, _) = if a.harness == HarnessId::Pi {
            let (rpc, rx) = Rpc::spawn(
                Path::new(&a.cwd),
                &a.runtime,
                a.approve,
                a.file().as_deref(),
                &self.tools,
            )?;
            (Arc::new(PiBackend::new(rpc)), rx)
        } else {
            let exe = a.runtime["executable"]
                .as_str()
                .with_context(|| format!("{} executable missing", a.harness.display_name()))?;
            let existing = match a.file() {
                Some(raw) => Some(SessionRef::parse(&raw)?.native_id),
                None => None,
            };
            if a.runtime["protocol"] == "codex-app-server" {
                let (backend, rx) = crate::codex_backend::CodexBackend::spawn(
                    Path::new(exe),
                    &a.cwd,
                    existing.as_deref(),
                    self.acp_sessions.clone(),
                )?;
                *a.path.lock().unwrap() = Some(backend.session_ref());
                *a.capabilities.lock().unwrap() = backend.capabilities();
                (Arc::new(backend), rx)
            } else {
                let (backend, rx) = crate::acp_backend::AcpBackend::spawn(
                    a.harness,
                    Path::new(exe),
                    &a.cwd,
                    existing.as_deref(),
                    self.acp_sessions.clone(),
                    Some(&self.standby),
                )?;
                *a.path.lock().unwrap() = Some(backend.session_ref());
                *a.capabilities.lock().unwrap() = backend.capabilities();
                (Arc::new(backend), rx)
            }
        };
        // Re-check shutdown after a potentially slow child handshake so no new
        // backend or reader thread escapes `shutdown()`.
        if a.closed.load(SeqCst) || self.draining.load(SeqCst) {
            backend.stop();
            anyhow::bail!("agent is stopping");
        }
        *a.backend.lock().unwrap() = Some(backend);
        let agent = a.clone();
        let host = self.clone();
        thread::spawn(move || host.receive(agent, generation, rx));
        let state = match a.state() {
            Ok(state) => state,
            Err(e) => {
                let backend = a.backend.lock().unwrap().take();
                if let Some(backend) = backend {
                    *a.last_stderr.lock().unwrap() = backend.stderr_tail();
                    backend.stop();
                }
                return Err(e);
            }
        };
        *a.last_stderr.lock().unwrap() = String::new();
        a.ready.store(true, SeqCst);
        a.touch();
        let mut reply = a.status("ready");
        if let Some(cfg) = state.get("configOptions") {
            reply["configOptions"] = cfg.clone();
        }
        reply["state"] = state;
        Ok(reply)
    }

    pub(crate) fn start(self: &Arc<Self>, a: &Arc<Agent>) -> Result<Value> {
        match self.boot(a) {
            Ok(v) => Ok(v),
            Err(e) => {
                if a.harness != HarnessId::Pi {
                    return Err(e);
                }
                let Some(file) = a.file() else { return Err(e) };
                let stderr = a
                    .backend()
                    .map(|b| b.stderr_tail())
                    .ok()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| a.last_stderr.lock().unwrap().clone());
                let reason = format!("{e}\n{stderr}").to_lowercase();
                if !(reason.contains("not a valid") && reason.contains("session")) {
                    return Err(e);
                }
                if let Ok(backend) = a.backend() {
                    backend.stop()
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
        let (runtime, approve) = if let Some(rt) = runtime {
            // Skip spawning the Node `config.cjs` helper when the workspace runtime
            // is already cached; check saved project trust directly in Rust.
            let trusted = crate::settings::get_project_trust(cwd)["saved"] != Value::Bool(false);
            (rt, trusted && allow_approval)
        } else {
            let info = self
                .tools
                .execute(json!({"channel":"prepare","args":[cwd],"runtime":Value::Null}))?;
            let rt = info["runtime"].clone();
            self.runtimes
                .lock()
                .unwrap()
                .insert(cwd.to_owned(), rt.clone());
            (rt, info["approve"] == true && allow_approval)
        };
        Ok(Arc::new(Agent {
            key: Mutex::new(key),
            harness: HarnessId::Pi,
            capabilities: Mutex::new(capabilities_for(HarnessId::Pi)),
            cwd: cwd.to_owned(),
            runtime,
            approve,
            path: Mutex::new(file.map(str::to_owned)),
            backend: Mutex::new(None),
            last_stderr: Mutex::default(),
            run: Mutex::default(),
            ready: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            switching: AtomicBool::new(false),
            known_message_count: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            touched: Mutex::new(Instant::now()),
        }))
    }

    pub(crate) fn prepare_acp_agent(
        &self,
        key: String,
        harness: HarnessId,
        cwd: &str,
        session_ref: Option<&str>,
    ) -> Result<Arc<Agent>> {
        let probed = crate::harness::probe_one(harness, None);
        let Some(exe) = probed.executable.filter(|_| probed.available) else {
            let reason = if probed.missing_reason.as_deref() == Some("desktop-binary-only") {
                format!(
                    "{} desktop GUI binary was found, but its CLI is missing.",
                    harness.display_name()
                )
            } else {
                format!(
                    "{} CLI is not installed on this machine.",
                    harness.display_name().trim_end_matches(" CLI")
                )
            };
            anyhow::bail!(reason);
        };
        let mut runtime = json!({
            "executable": exe.to_string_lossy(),
            "protocol": probed.protocol.as_str(),
        });
        if let Some(version) = probed.version {
            runtime["version"] = Value::String(version);
        }
        Ok(Arc::new(Agent {
            key: Mutex::new(key),
            harness,
            capabilities: Mutex::new(capabilities_for_protocol(harness, probed.protocol)),
            cwd: cwd.to_owned(),
            runtime,
            approve: true,
            path: Mutex::new(session_ref.map(str::to_owned)),
            backend: Mutex::new(None),
            last_stderr: Mutex::default(),
            run: Mutex::default(),
            ready: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            switching: AtomicBool::new(false),
            known_message_count: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            touched: Mutex::new(Instant::now()),
        }))
    }
}
