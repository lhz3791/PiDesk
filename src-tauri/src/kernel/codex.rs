//! Codex kernel driver supporting `codex app-server` and legacy `codex-acp`.
use super::{
    BootContext, BootedBackend, KernelDriver, LifecyclePolicy, PreparedRuntime, SyncContext,
};
use crate::{
    agent::Agents,
    backend::SessionBackend,
    harness::{
        capabilities_for_protocol, invalidate_version, probe_one, HarnessId, HarnessProtocol,
        ProbedHarness, SessionRef,
    },
    tools::Tools,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
};

pub struct CodexDriver;

pub(super) fn probe_prepared(id: HarnessId) -> Result<PreparedRuntime> {
    let probed = probe_one(id, None);
    let Some(exe) = probed.executable.filter(|_| probed.available) else {
        let reason = if probed.missing_reason.as_deref() == Some("desktop-binary-only") {
            format!(
                "{} desktop GUI binary was found, but its CLI is missing.",
                id.display_name()
            )
        } else {
            format!(
                "{} CLI is not installed on this machine.",
                id.display_name().trim_end_matches(" CLI")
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
    Ok(PreparedRuntime {
        runtime,
        capabilities: capabilities_for_protocol(id, probed.protocol),
        approve: true,
    })
}

fn codex_app_server_exe() -> Option<std::path::PathBuf> {
    let probed = probe_one(HarnessId::Codex, None);
    (probed.available && probed.protocol == HarnessProtocol::CodexAppServer)
        .then_some(probed.executable)
        .flatten()
}

impl KernelDriver for CodexDriver {
    fn id(&self) -> HarnessId {
        HarnessId::Codex
    }

    fn policy(&self) -> LifecyclePolicy {
        LifecyclePolicy {
            dormant_preview: false,
            syncs_remote_sessions: true,
            supports_standby: false,
            exclusive_session_lock: true,
            supports_repair: false,
            supports_archive: false,
        }
    }

    fn probe(&self, _pi_runtime: Option<&Value>) -> ProbedHarness {
        probe_one(HarnessId::Codex, None)
    }

    fn cli_update_probe(&self) -> Value {
        let info = self.probe(None);
        if info.protocol != HarnessProtocol::CodexAppServer {
            return json!({});
        }
        json!({"path": info.executable, "version": info.version})
    }

    fn prepare(
        &self,
        _cwd: &str,
        _allow_approval: bool,
        _cached_runtime: Option<Value>,
        _tools: &Arc<Tools>,
        _runtimes: &Mutex<HashMap<String, Value>>,
    ) -> Result<PreparedRuntime> {
        probe_prepared(HarnessId::Codex)
    }

    fn boot(&self, ctx: BootContext<'_>) -> Result<BootedBackend> {
        let exe = ctx.runtime["executable"]
            .as_str()
            .with_context(|| format!("{} executable missing", HarnessId::Codex.display_name()))?;
        let existing = match ctx.session_path {
            Some(raw) => Some(SessionRef::parse(raw)?.native_id),
            None => None,
        };
        if ctx.runtime["protocol"] == "codex-app-server" {
            let (backend, rx) = crate::codex_backend::CodexBackend::spawn(
                Path::new(exe),
                ctx.cwd,
                existing.as_deref(),
                ctx.acp_sessions.clone(),
            )?;
            let session_ref = Some(backend.session_ref());
            let capabilities = Some(backend.capabilities());
            Ok(BootedBackend {
                backend: Arc::new(backend),
                rx,
                session_ref,
                capabilities,
                from_standby: false,
            })
        } else {
            let (backend, rx) = crate::acp_backend::AcpBackend::spawn(
                HarnessId::Codex,
                Path::new(exe),
                ctx.cwd,
                existing.as_deref(),
                ctx.acp_sessions.clone(),
                Some(ctx.standby),
            )?;
            let from_standby = backend.from_standby();
            let session_ref = Some(backend.session_ref());
            let capabilities = Some(backend.capabilities());
            Ok(BootedBackend {
                backend: Arc::new(backend),
                rx,
                session_ref,
                capabilities,
                from_standby,
            })
        }
    }

    fn sync_and_warm(&self, ctx: SyncContext<'_>, on_listed: &dyn Fn()) -> Result<bool> {
        let probed = probe_one(HarnessId::Codex, None);
        let Some(exe) = probed.executable.filter(|_| probed.available) else {
            return Ok(false);
        };
        if probed.protocol == HarnessProtocol::CodexAppServer {
            let changed =
                crate::codex_backend::sync_remote_sessions(&exe, ctx.cwd, ctx.acp_sessions)?;
            if changed {
                on_listed();
            }
            Ok(changed)
        } else {
            crate::acp_backend::sync_remote_sessions_with_notify(
                HarnessId::Codex,
                &exe,
                ctx.cwd,
                ctx.acp_sessions,
                ctx.reservation,
                on_listed,
            )
        }
    }

    fn preview_messages(
        &self,
        _path: &str,
        cwd: Option<&str>,
        session: &SessionRef,
        agents: &Agents,
    ) -> Result<Value> {
        let cwd = cwd.context("Session not found")?;
        let runtime = probe_one(HarnessId::Codex, None);
        ensure!(
            runtime.protocol == HarnessProtocol::CodexAppServer,
            "Read-only preview requires Codex app-server"
        );
        let exe = runtime
            .executable
            .filter(|_| runtime.available)
            .context("Codex CLI is not installed on this machine")?;
        let rows = crate::codex_backend::read_only_messages(&exe, cwd, &session.native_id)?;
        Ok(agents.events.history.rows(rows))
    }

    fn rename_inactive(&self, cwd: &str, native_id: &str, name: &str) -> Result<()> {
        if let Some(exe) = codex_app_server_exe() {
            crate::codex_backend::rename_remote_session(&exe, cwd, native_id, name)?;
        }
        Ok(())
    }

    fn delete_inactive(&self, cwd: &str, native_id: &str) -> Result<()> {
        if let Some(exe) = codex_app_server_exe() {
            crate::codex_backend::delete_remote_session(&exe, cwd, native_id)?;
        }
        Ok(())
    }

    fn on_invalidate(&self, _runtimes: &Mutex<HashMap<String, Value>>, bin_path: Option<&Path>) {
        if let Some(path) = bin_path {
            invalidate_version(path);
        }
    }
}
