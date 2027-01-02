//! Declarative ACP kernel driver shared by OpenCode, Grok Build, Gemini, and Claude.
use super::{
    codex::probe_prepared, BootContext, BootedBackend, KernelDriver, LifecyclePolicy,
    PreparedRuntime, SyncContext,
};
use crate::{
    backend::SessionBackend,
    harness::{invalidate_version, probe_one, HarnessId, ProbedHarness, SessionRef},
    tools::Tools,
};
use anyhow::{Context, Result};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
};

struct AcpDriverSpec {
    id: HarnessId,
    supports_standby: bool,
    remote_rename: bool,
    remote_delete: bool,
}

pub struct AcpDriver {
    spec: AcpDriverSpec,
}

impl AcpDriver {
    pub const fn opencode() -> Self {
        Self {
            spec: AcpDriverSpec {
                id: HarnessId::OpenCode,
                supports_standby: true,
                remote_rename: false,
                remote_delete: true,
            },
        }
    }

    pub const fn grok() -> Self {
        Self {
            spec: AcpDriverSpec {
                id: HarnessId::Grok,
                supports_standby: true,
                remote_rename: true,
                remote_delete: true,
            },
        }
    }

    pub const fn gemini() -> Self {
        Self {
            spec: AcpDriverSpec {
                id: HarnessId::Gemini,
                supports_standby: false,
                remote_rename: false,
                remote_delete: false,
            },
        }
    }

    pub const fn claude() -> Self {
        Self {
            spec: AcpDriverSpec {
                id: HarnessId::Claude,
                supports_standby: false,
                remote_rename: false,
                remote_delete: false,
            },
        }
    }
}

impl KernelDriver for AcpDriver {
    fn id(&self) -> HarnessId {
        self.spec.id
    }

    fn policy(&self) -> LifecyclePolicy {
        LifecyclePolicy {
            dormant_preview: false,
            syncs_remote_sessions: true,
            supports_standby: self.spec.supports_standby,
            exclusive_session_lock: false,
            supports_repair: false,
            supports_archive: false,
        }
    }

    fn probe(&self, _pi_runtime: Option<&Value>) -> ProbedHarness {
        probe_one(self.spec.id, None)
    }

    fn prepare(
        &self,
        _cwd: &str,
        _allow_approval: bool,
        _cached_runtime: Option<Value>,
        _tools: &Arc<Tools>,
        _runtimes: &Mutex<HashMap<String, Value>>,
    ) -> Result<PreparedRuntime> {
        probe_prepared(self.spec.id)
    }

    fn boot(&self, ctx: BootContext<'_>) -> Result<BootedBackend> {
        let exe = ctx.runtime["executable"]
            .as_str()
            .with_context(|| format!("{} executable missing", self.spec.id.display_name()))?;
        let existing = match ctx.session_path {
            Some(raw) => Some(SessionRef::parse(raw)?.native_id),
            None => None,
        };
        let (backend, rx) = crate::acp_backend::AcpBackend::spawn(
            self.spec.id,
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

    fn sync_and_warm(&self, ctx: SyncContext<'_>, on_listed: &dyn Fn()) -> Result<bool> {
        let probed = probe_one(self.spec.id, None);
        let Some(exe) = probed.executable.filter(|_| probed.available) else {
            return Ok(false);
        };
        crate::acp_backend::sync_remote_sessions_with_notify(
            self.spec.id,
            &exe,
            ctx.cwd,
            ctx.acp_sessions,
            ctx.reservation,
            on_listed,
        )
    }

    fn rename_inactive(&self, cwd: &str, native_id: &str, name: &str) -> Result<()> {
        if !self.spec.remote_rename {
            return Ok(());
        }
        let probed = probe_one(self.spec.id, None);
        if let Some(exe) = probed.executable.filter(|_| probed.available) {
            if self.spec.id == HarnessId::Grok {
                crate::acp_backend::rename_grok_remote_session(&exe, cwd, native_id, name)?;
            }
        }
        Ok(())
    }

    fn delete_inactive(&self, cwd: &str, native_id: &str) -> Result<()> {
        if !self.spec.remote_delete {
            return Ok(());
        }
        let probed = probe_one(self.spec.id, None);
        if let Some(exe) = probed.executable.filter(|_| probed.available) {
            match self.spec.id {
                HarnessId::OpenCode => {
                    crate::acp_backend::delete_remote_session(&exe, cwd, native_id)?;
                }
                HarnessId::Grok => {
                    crate::acp_backend::delete_grok_remote_session(&exe, cwd, native_id)?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn on_invalidate(&self, _runtimes: &Mutex<HashMap<String, Value>>, bin_path: Option<&Path>) {
        if let Some(path) = bin_path {
            invalidate_version(path);
        }
    }
}
