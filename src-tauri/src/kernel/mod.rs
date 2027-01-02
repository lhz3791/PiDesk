//! Unified kernel driver registry and lifecycle policy. Orchestrators call
//! `registry()` instead of branching on concrete harness IDs or protocols.
mod acp;
mod codex;
mod pi;
pub mod standby;

pub use standby::{Reservation, Standby, WarmProcess};

use crate::{
    agent::Agents,
    backend::SessionBackend,
    harness::{HarnessId, ProbedHarness, SessionRef},
    rpc::Incoming,
    session_index::SessionIndex,
    tools::Tools,
};
use anyhow::Result;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{atomic::AtomicBool, mpsc, Arc, LazyLock, Mutex},
};

#[derive(Debug, Clone, Copy)]
pub struct LifecyclePolicy {
    pub dormant_preview: bool,
    pub syncs_remote_sessions: bool,
    pub supports_standby: bool,
    pub exclusive_session_lock: bool,
    pub supports_repair: bool,
    pub supports_archive: bool,
}

pub struct PreparedRuntime {
    pub runtime: Value,
    pub capabilities: Value,
    pub approve: bool,
}

pub struct BootContext<'a> {
    pub cwd: &'a str,
    pub runtime: &'a Value,
    pub approve: bool,
    pub session_path: Option<&'a str>,
    pub tools: &'a Arc<Tools>,
    pub acp_sessions: &'a Arc<SessionIndex>,
    pub standby: &'a Standby,
}

pub struct BootedBackend {
    pub backend: Arc<dyn SessionBackend>,
    pub rx: mpsc::Receiver<Incoming>,
    pub session_ref: Option<String>,
    pub capabilities: Option<Value>,
    pub from_standby: bool,
}

pub struct SyncContext<'a> {
    pub cwd: &'a str,
    pub acp_sessions: &'a Arc<SessionIndex>,
    pub tools: &'a Arc<Tools>,
    pub runtimes: &'a Mutex<HashMap<String, Value>>,
    pub reservation: Option<Reservation>,
    pub draining: &'a AtomicBool,
}

pub trait KernelDriver: Send + Sync {
    fn id(&self) -> HarnessId;
    fn policy(&self) -> LifecyclePolicy;
    fn probe(&self, pi_runtime: Option<&Value>) -> ProbedHarness;

    fn cli_update_probe(&self) -> Value {
        let info = self.probe(None);
        json!({"path": info.executable, "version": info.version})
    }

    fn prepare(
        &self,
        cwd: &str,
        allow_approval: bool,
        cached_runtime: Option<Value>,
        tools: &Arc<Tools>,
        runtimes: &Mutex<HashMap<String, Value>>,
    ) -> Result<PreparedRuntime>;
    fn boot(&self, ctx: BootContext<'_>) -> Result<BootedBackend>;

    fn try_repair(
        &self,
        _cwd: &str,
        _session_path: &str,
        _error: &anyhow::Error,
        _stderr: &str,
        _tools: &Arc<Tools>,
    ) -> Result<bool> {
        Ok(false)
    }

    fn sync_and_warm(&self, _ctx: SyncContext<'_>, _on_listed: &dyn Fn()) -> Result<bool> {
        Ok(false)
    }

    fn preview_messages(
        &self,
        _path: &str,
        _cwd: Option<&str>,
        _session: &SessionRef,
        _agents: &Agents,
    ) -> Result<Value> {
        anyhow::bail!("Read-only session preview unavailable")
    }

    fn rename_inactive(&self, _cwd: &str, _native_id: &str, _name: &str) -> Result<()> {
        Ok(())
    }

    fn delete_inactive(&self, _cwd: &str, _native_id: &str) -> Result<()> {
        Ok(())
    }

    fn on_invalidate(&self, _runtimes: &Mutex<HashMap<String, Value>>, _bin_path: Option<&Path>) {}
}

pub struct KernelRegistry {
    by_id: HashMap<HarnessId, &'static dyn KernelDriver>,
    visible: Vec<&'static dyn KernelDriver>,
}

impl KernelRegistry {
    pub fn get(&self, id: HarnessId) -> &'static dyn KernelDriver {
        self.by_id[&id]
    }

    pub fn is_visible(&self, id: HarnessId) -> bool {
        self.visible.iter().any(|driver| driver.id() == id)
    }

    pub fn visible(&self) -> &[&'static dyn KernelDriver] {
        &self.visible
    }

    pub fn standby_ids(&self) -> impl Iterator<Item = HarnessId> + '_ {
        self.visible
            .iter()
            .filter(|driver| driver.policy().supports_standby)
            .map(|driver| driver.id())
    }

    pub fn probe_all(&self, pi_runtime: Option<&Value>) -> Vec<Value> {
        std::thread::scope(|scope| {
            let handles: Vec<_> = self
                .visible
                .iter()
                .map(|driver| scope.spawn(move || driver.probe(pi_runtime).to_json()))
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        })
    }
}

static PI: pi::PiDriver = pi::PiDriver;
static OPENCODE: acp::AcpDriver = acp::AcpDriver::opencode();
static CODEX: codex::CodexDriver = codex::CodexDriver;
static GROK: acp::AcpDriver = acp::AcpDriver::grok();
static GEMINI: acp::AcpDriver = acp::AcpDriver::gemini();
static CLAUDE: acp::AcpDriver = acp::AcpDriver::claude();

static REGISTRY: LazyLock<KernelRegistry> = LazyLock::new(|| {
    let all: [&'static dyn KernelDriver; 6] = [&PI, &OPENCODE, &CODEX, &GROK, &GEMINI, &CLAUDE];
    let by_id = all.into_iter().map(|d| (d.id(), d)).collect();
    let visible = vec![
        &PI as &'static dyn KernelDriver,
        &OPENCODE,
        &CODEX,
        &GROK,
    ];
    KernelRegistry { by_id, visible }
});

pub fn registry() -> &'static KernelRegistry {
    &REGISTRY
}

#[cfg(test)]
mod contract_tests;
#[cfg(test)]
mod tests;
