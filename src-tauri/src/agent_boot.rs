//! Backend boot, startup repair, and agent preparation driven by `kernel::registry()`.
use crate::{
    agent::{Agent, Agents},
    kernel::{self, BootContext},
    harness::HarnessId,
};
use anyhow::{ensure, Result};
use serde_json::Value;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Arc, Mutex,
    },
    thread,
    time::Instant,
};

impl Agents {
    pub(crate) fn reserve_standby(
        &self,
        harness: HarnessId,
        cwd: &str,
    ) -> Option<kernel::Reservation> {
        if !kernel::registry().get(harness).policy().supports_standby {
            return None;
        }
        let ticket = self.standby.reserve(harness);
        let book = self.book.lock().unwrap();
        if self.draining.load(SeqCst)
            || book.list.len() >= 6
            || book
                .list
                .values()
                .any(|a| a.cwd == cwd && a.harness == harness && a.has_backend())
        {
            return None;
        }
        Some(ticket)
    }

    pub(crate) fn needs_standby(&self, harness: HarnessId, cwd: &str) -> bool {
        if !kernel::registry().get(harness).policy().supports_standby
            || self.draining.load(SeqCst)
        {
            return false;
        }
        let book = self.book.lock().unwrap();
        if book.list.len() >= 6
            || book
                .list
                .values()
                .any(|a| a.cwd == cwd && a.harness == harness && a.has_backend())
        {
            return false;
        }
        drop(book);
        !self.standby.has_cwd(harness, cwd)
    }

    pub fn boot(self: &Arc<Self>, a: &Arc<Agent>) -> Result<Value> {
        ensure!(
            !a.closed.load(SeqCst) && !self.draining.load(SeqCst),
            "agent is stopping"
        );
        let generation = a.generation.fetch_add(1, SeqCst) + 1;
        let session_path = a.file();
        let started = Instant::now();
        let booted = kernel::registry().get(a.harness).boot(BootContext {
            cwd: &a.cwd,
            runtime: &a.runtime,
            approve: a.approve,
            session_path: session_path.as_deref(),
            tools: &self.tools,
            acp_sessions: &self.acp_sessions,
            standby: &self.standby,
        })?;
        let boot_ms = started.elapsed().as_millis();
        let from_standby = booted.from_standby;
        if let Some(session_ref) = booted.session_ref {
            *a.path.lock().unwrap() = Some(session_ref);
        }
        if let Some(capabilities) = booted.capabilities {
            *a.capabilities.lock().unwrap() = capabilities;
        }
        let backend = booted.backend;
        // Re-check shutdown after a potentially slow child handshake so no new
        // backend or reader thread escapes `shutdown()`.
        if a.closed.load(SeqCst) || self.draining.load(SeqCst) {
            backend.stop();
            anyhow::bail!("agent is stopping");
        }
        *a.backend.lock().unwrap() = Some(backend);
        let agent = a.clone();
        let host = self.clone();
        let rx = booted.rx;
        thread::spawn(move || host.receive(agent, generation, rx));
        let state_started = Instant::now();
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
        if std::env::var_os("PIDESK_TRACE_BOOT").is_some() {
            eprintln!(
                "[pidesk:boot] harness={} mode={} boot_ms={} state_ms={} total_ms={}",
                a.harness.as_str(),
                if from_standby { "warm" } else { "cold" },
                boot_ms,
                state_started.elapsed().as_millis(),
                started.elapsed().as_millis(),
            );
        }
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
                let driver = kernel::registry().get(a.harness);
                if !driver.policy().supports_repair {
                    return Err(e);
                }
                let Some(file) = a.file() else { return Err(e) };
                let stderr = a
                    .backend()
                    .map(|b| b.stderr_tail())
                    .ok()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| a.last_stderr.lock().unwrap().clone());
                if !driver.try_repair(&a.cwd, &file, &e, &stderr, &self.tools)? {
                    return Err(e);
                }
                if let Ok(backend) = a.backend() {
                    backend.stop();
                }
                self.boot(a)
            }
        }
    }

    pub(crate) fn prepare_agent(
        &self,
        key: String,
        harness: HarnessId,
        cwd: &str,
        file: Option<&str>,
        allow_approval: bool,
        runtime: Option<Value>,
    ) -> Result<Arc<Agent>> {
        let prepared = kernel::registry().get(harness).prepare(
            cwd,
            allow_approval,
            runtime,
            &self.tools,
            &self.runtimes,
        )?;
        Ok(Arc::new(Agent {
            key: Mutex::new(key),
            harness,
            capabilities: Mutex::new(prepared.capabilities),
            cwd: cwd.to_owned(),
            runtime: prepared.runtime,
            approve: prepared.approve,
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
}
