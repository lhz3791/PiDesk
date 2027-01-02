//! Native Pi RPC kernel driver: preserves dormant preview, project trust
//! checks, corrupt-session repair, and blank-session standby prewarming.
use super::{
    BootContext, BootedBackend, KernelDriver, LifecyclePolicy, PreparedRuntime, SyncContext,
    WarmProcess,
};
use crate::{
    agent::Agents,
    harness::{capabilities_for, probe_one, HarnessId, ProbedHarness, SessionRef},
    pi_backend::PiBackend,
    rpc::{Incoming, Rpc},
    tools::Tools,
};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    any::Any,
    collections::HashMap,
    path::Path,
    sync::{atomic::Ordering::SeqCst, mpsc, Arc, Mutex},
};

pub(crate) struct PiWarm {
    pub(crate) rpc: Rpc,
    pub(crate) rx: mpsc::Receiver<Incoming>,
    pub(crate) approve: bool,
}

impl WarmProcess for PiWarm {
    fn is_usable(&self) -> bool {
        if self.rpc.ended() {
            return false;
        }
        // Only stderr noise is safe to discard; never swallow dialogs or events.
        for _ in 0..128 {
            match self.rx.try_recv() {
                Ok(Incoming::Stderr(_)) => {}
                Err(mpsc::TryRecvError::Empty) => return true,
                _ => return false,
            }
        }
        false
    }

    fn variant(&self) -> &str {
        if self.approve {
            "approve"
        } else {
            "no-approve"
        }
    }

    fn into_any(self: Box<Self>) -> Box<dyn Any + Send> {
        self
    }
}

fn approve_variant(approve: bool) -> &'static str {
    if approve {
        "approve"
    } else {
        "no-approve"
    }
}

fn resolve_runtime(
    cwd: &str,
    cached_runtime: Option<Value>,
    tools: &Arc<Tools>,
    runtimes: &Mutex<HashMap<String, Value>>,
) -> Result<(Value, bool)> {
    if let Some(rt) = cached_runtime {
        // Skip spawning the Node `config.cjs` helper when the workspace runtime
        // is already cached; check saved project trust directly in Rust.
        let trusted = crate::settings::get_project_trust(cwd)["saved"] != Value::Bool(false);
        Ok((rt, trusted))
    } else {
        let info = tools.execute(json!({"channel":"prepare","args":[cwd],"runtime":Value::Null}))?;
        let rt = info["runtime"].clone();
        runtimes.lock().unwrap().insert(cwd.to_owned(), rt.clone());
        Ok((rt, info["approve"] == true))
    }
}

pub struct PiDriver;

impl KernelDriver for PiDriver {
    fn id(&self) -> HarnessId {
        HarnessId::Pi
    }

    fn policy(&self) -> LifecyclePolicy {
        LifecyclePolicy {
            dormant_preview: true,
            syncs_remote_sessions: false,
            supports_standby: true,
            exclusive_session_lock: false,
            supports_repair: true,
            supports_archive: true,
        }
    }

    fn probe(&self, pi_runtime: Option<&Value>) -> ProbedHarness {
        probe_one(HarnessId::Pi, pi_runtime)
    }

    fn prepare(
        &self,
        cwd: &str,
        allow_approval: bool,
        cached_runtime: Option<Value>,
        tools: &Arc<Tools>,
        runtimes: &Mutex<HashMap<String, Value>>,
    ) -> Result<PreparedRuntime> {
        let (runtime, trusted) = resolve_runtime(cwd, cached_runtime, tools, runtimes)?;
        Ok(PreparedRuntime {
            runtime,
            capabilities: capabilities_for(HarnessId::Pi),
            approve: trusted && allow_approval,
        })
    }

    fn boot(&self, ctx: BootContext<'_>) -> Result<BootedBackend> {
        let variant = approve_variant(ctx.approve);
        let warm = ctx.session_path.is_none().then(|| {
            let cli_path = ctx.runtime["cliPath"].as_str()?;
            ctx.standby
                .claim(HarnessId::Pi, ctx.cwd, Path::new(cli_path), variant)
                .and_then(|w| w.into_any().downcast::<PiWarm>().ok())
        });
        let (rpc, rx, from_standby) = if let Some(Some(warm)) = warm {
            (warm.rpc, warm.rx, true)
        } else {
            let (rpc, rx) = Rpc::spawn(
                Path::new(ctx.cwd),
                ctx.runtime,
                ctx.approve,
                ctx.session_path,
                ctx.tools,
            )?;
            (rpc, rx, false)
        };
        Ok(BootedBackend {
            backend: Arc::new(PiBackend::new(rpc)),
            rx,
            session_ref: None,
            capabilities: None,
            from_standby,
        })
    }

    fn try_repair(
        &self,
        cwd: &str,
        session_path: &str,
        error: &anyhow::Error,
        stderr: &str,
        tools: &Arc<Tools>,
    ) -> Result<bool> {
        let reason = format!("{error}\n{stderr}").to_lowercase();
        if !(reason.contains("not a valid") && reason.contains("session")) {
            return Ok(false);
        }
        Ok(tools.run("repair", json!([session_path, cwd]))?["repaired"] == true)
    }

    fn sync_and_warm(&self, ctx: SyncContext<'_>, _on_listed: &dyn Fn()) -> Result<bool> {
        let Some(reservation) = ctx.reservation else {
            return Ok(false);
        };
        // Never execute untrusted `.pi/` project resources in the background.
        let trust = crate::settings::get_project_trust(ctx.cwd);
        if trust["sessionOnly"] == true {
            return Ok(false);
        }
        let approve = trust["saved"] != Value::Bool(false);
        let cached = ctx.runtimes.lock().unwrap().get(ctx.cwd).cloned();
        let (runtime, _) = resolve_runtime(ctx.cwd, cached, ctx.tools, ctx.runtimes)?;
        if runtime["nodeTooOld"] == true || ctx.draining.load(SeqCst) {
            return Ok(false);
        }
        let cli_path = runtime["cliPath"]
            .as_str()
            .filter(|s| !s.is_empty())
            .context("Pi CLI path missing")?;
        let variant = approve_variant(approve);
        let Some(guard) = reservation.begin(Path::new(cli_path), ctx.cwd, variant) else {
            return Ok(false);
        };
        let (rpc, rx) = Rpc::spawn(Path::new(ctx.cwd), &runtime, approve, None, ctx.tools)?;
        // Wait for Node, Pi, and extensions to finish initializing before parking.
        rpc.request(json!({"type": "get_state"}))?;
        if guard.is_abandoned() || ctx.draining.load(SeqCst) {
            rpc.stop();
            return Ok(false);
        }
        guard.finish(Box::new(PiWarm { rpc, rx, approve }));
        Ok(false)
    }

    fn preview_messages(
        &self,
        path: &str,
        _cwd: Option<&str>,
        _session: &SessionRef,
        agents: &Agents,
    ) -> Result<Value> {
        agents.stored_messages(path)
    }

    fn on_invalidate(&self, runtimes: &Mutex<HashMap<String, Value>>, _bin_path: Option<&Path>) {
        runtimes.lock().unwrap().clear();
    }
}
