//! Generic `SessionBackend` implementation for any curated ACP harness
//! (`opencode acp`, `gemini --acp`, `claude-agent-acp`, `codex-acp`).
mod background;
mod bridge;
mod grok;
mod list;
mod opencode;
mod prompt;
mod standby;
mod switch;
#[cfg(test)]
mod tests;

use bridge::BridgeItem;
pub use grok::{
    delete_remote_session as delete_grok_remote_session,
    rename_remote_session as rename_grok_remote_session,
};
pub use list::sync_remote_sessions;
pub use opencode::delete_remote_session;
pub(crate) use standby::{Reservation, Standby};

use crate::{
    acp_project::{
        capabilities_from_init, current_model_with_meta, current_thinking_level,
        extract_config_options, extract_model_metadata, extract_models_with_meta,
        find_model_option, merge_config_options, AcpProjector,
    },
    acp_rpc::AcpRpc,
    backend::{SessionBackend, SwitchedSession},
    harness::{spawn_spec, HarnessId, SessionRef},
    rpc::Incoming,
    session_index::{now_iso, AcpSessionRecord, IndexUpdate, SessionIndex},
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const INIT_TIMEOUT: Duration = Duration::from_secs(15);
const SESSION_TIMEOUT: Duration = Duration::from_secs(20);
const CONFIG_TIMEOUT: Duration = Duration::from_secs(10);
const LIST_TIMEOUT: Duration = Duration::from_secs(5);

struct ActiveTurn {
    started: Instant,
    kind: background::TurnKind,
    steps: Option<mpsc::SyncSender<()>>,
}

pub struct AcpBackend {
    harness: HarnessId,
    executable: PathBuf,
    cwd: String,
    rpc: Arc<AcpRpc>,
    session_slot: Arc<Mutex<String>>,
    session_ref: Arc<Mutex<String>>,
    capabilities: Mutex<Value>,
    native_delete: bool,
    native_close: bool,
    native_resume: bool,
    opencode: Arc<Mutex<Option<opencode::OpenCode>>>,
    blank_id: Mutex<Option<String>>,
    projector: Arc<Mutex<AcpProjector>>,
    streaming: Arc<AtomicBool>,
    active_turn: Arc<Mutex<Option<ActiveTurn>>>,
    last_activity: Arc<AtomicU64>,
    steering: Mutex<()>,
    pending_permissions: Arc<Mutex<HashMap<String, Value>>>,
    event_tx: mpsc::SyncSender<BridgeItem>,
    index: Arc<SessionIndex>,
    created_at: Arc<Mutex<String>>,
}

fn initialize(rpc: &AcpRpc, timeout: Duration) -> Result<Value> {
    rpc.request(
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": {"name": "pidesk", "version": env!("CARGO_PKG_VERSION")},
        }),
        Some(timeout),
    )
}

fn load_session(
    rpc: &AcpRpc,
    projector: &Mutex<AcpProjector>,
    id: &str,
    cwd: &str,
) -> Result<Value> {
    projector.lock().unwrap().replaying = true;
    let loaded = rpc.request(
        "session/load",
        json!({"sessionId": id, "cwd": cwd, "mcpServers": []}),
        Some(SESSION_TIMEOUT),
    );
    // The load response can arrive before the reader drains replayed messages.
    rpc.flush_updates();
    projector.lock().unwrap().finish_replay();
    loaded
}

impl AcpBackend {
    pub fn spawn(
        harness: HarnessId,
        executable: &Path,
        cwd: &str,
        existing_session_id: Option<&str>,
        index: Arc<SessionIndex>,
        standby: Option<&Standby>,
    ) -> Result<(Self, mpsc::Receiver<Incoming>)> {
        let initialized = standby
            .filter(|_| harness == HarnessId::OpenCode)
            .and_then(|slot| slot.claim(cwd, executable));
        let (rpc, acp_rx, init) = if let Some(process) = initialized {
            (process.rpc, process.rx, Some(process.init))
        } else {
            let (program, args) = spawn_spec(harness, executable)?;
            let (rpc, rx) = AcpRpc::spawn(&program, &args, Path::new(cwd))?;
            (rpc, rx, None)
        };
        let rpc = Arc::new(rpc);
        let (bridge_tx, bridge_rx) = mpsc::sync_channel::<BridgeItem>(256);
        let ctx = background::TurnContext::new(rpc.clone(), harness, cwd.to_owned(), existing_session_id, index.clone(), bridge_tx.clone());
        let (projector, streaming, active_turn, last_activity) =
            (ctx.projector.clone(), ctx.streaming.clone(), ctx.active_turn.clone(), ctx.last_activity.clone());
        let (pending_permissions, session_slot, session_ref_slot, opencode_slot, created_at_slot) =
            (ctx.pending_permissions.clone(), ctx.session_slot.clone(), ctx.session_ref.clone(), ctx.opencode.clone(), ctx.created_at.clone());
        let out_rx = bridge::start(acp_rx, bridge_rx, ctx);

        let init = match init {
            Some(init) => init,
            None => {
                // A cold open may race a Windows sidebar sync or miss standby.
                #[cfg(windows)]
                if harness == HarnessId::OpenCode {
                    opencode::SchemaProbe::start(executable, cwd, existing_session_id);
                }
                initialize(&rpc, INIT_TIMEOUT)?
            }
        };
        let agent_caps = &init["agentCapabilities"];
        let mut capabilities = capabilities_from_init(harness, agent_caps);
        if prompt::supports_steering(harness, &init, &rpc) {
            capabilities["directSteering"] = json!(true);
        }
        let can_load = agent_caps["loadSession"] == true;
        let native_delete = agent_caps["sessionCapabilities"]["delete"].is_object();
        let native_close = agent_caps["sessionCapabilities"]["close"].is_object();
        let native_resume = agent_caps["sessionCapabilities"]["resume"].is_object();

        let init_meta = extract_model_metadata(&init);
        if !init_meta.is_empty() {
            projector.lock().unwrap().model_meta.extend(init_meta);
        }

        ensure!(
            existing_session_id.is_none() || can_load,
            "{} does not support loading saved sessions",
            harness.display_name()
        );
        let (session_id, init_result, opencode) = switch::open_session(
            &rpc,
            &projector,
            harness,
            executable,
            cwd,
            existing_session_id,
            &mut capabilities,
        )?;
        let config_options = extract_config_options(&init_result);
        let session_meta = extract_model_metadata(&init_result);
        {
            let mut p = projector.lock().unwrap();
            if !session_meta.is_empty() {
                p.model_meta.extend(session_meta);
            }
            if config_options.as_array().is_some_and(|a| !a.is_empty()) {
                p.config_options = config_options;
            }
            p.sync_model_context_window();
        }

        let session_ref = SessionRef {
            harness,
            native_id: session_id.clone(),
        }
        .format();
        *session_slot.lock().unwrap() = session_id.clone();
        *session_ref_slot.lock().unwrap() = session_ref.clone();
        *opencode_slot.lock().unwrap() = opencode.clone();
        let backend = Self {
            harness,
            executable: executable.to_owned(),
            cwd: cwd.to_owned(),
            rpc,
            session_slot,
            session_ref: session_ref_slot,
            capabilities: Mutex::new(capabilities),
            native_delete,
            native_close,
            native_resume,
            opencode: opencode_slot,
            blank_id: Mutex::new(existing_session_id.is_none().then(|| session_id.clone())),
            projector: projector.clone(),
            streaming,
            active_turn,
            last_activity,
            steering: Mutex::new(()),
            pending_permissions,
            event_tx: bridge_tx.clone(),
            index,
            created_at: created_at_slot,
        };
        backend.sync_index(IndexUpdate::Replay);
        if existing_session_id.is_some() {
            if let Some(api) = opencode {
                api.restore_stats_async(projector, bridge_tx, session_id, session_ref);
            }
        }
        Ok((backend, out_rx))
    }

    pub fn session_id(&self) -> String {
        self.session_slot.lock().unwrap().clone()
    }

    pub fn session_ref(&self) -> String {
        self.session_ref.lock().unwrap().clone()
    }

    fn turn_context(&self) -> background::TurnContext {
        background::TurnContext::from_backend(self)
    }
}

impl SessionBackend for AcpBackend {
    fn capabilities(&self) -> Value {
        self.capabilities.lock().unwrap().clone()
    }

    fn state(&self) -> Result<Value> {
        ensure!(!self.rpc.ended(), "ACP process is not running");
        Ok(self.build_state())
    }

    fn probe_state(&self) -> Result<Value> {
        self.state()
    }

    fn prompt(&self, cmd: Value) -> Result<Value> {
        self.blank_id.lock().unwrap().take();
        self.start_prompt(cmd)
    }

    fn steer(&self, cmd: Value) -> Result<Value> {
        self.steer_prompt(cmd)
    }

    fn abort(&self) -> Result<Value> {
        background::abort(self)
    }

    fn get_messages(&self) -> Result<Value> {
        // Move the snapshot into the response without serializing it a second time.
        let mut reply = json!({});
        reply["messages"] = self.projector.lock().unwrap().messages();
        Ok(reply)
    }

    fn fork_messages(&self) -> Result<Value> {
        let api = self.opencode.lock().unwrap().clone();
        match api {
            Some(api) => api.points(&self.projector),
            None => Ok(json!([])),
        }
    }

    fn fork(&self, id: &str) -> Result<Value> {
        ensure!(self.capabilities()["fork"] == true, "Forking unavailable");
        let api = self.opencode.lock().unwrap().clone();
        api.context("OpenCode API unavailable")?.fork(id)
    }

    fn revert(&self, id: &str) -> Result<Value> {
        ensure!(
            self.capabilities()["revert"] == "chat-only",
            "Editing unavailable"
        );
        let api = self.opencode.lock().unwrap().clone();
        api.context("OpenCode API unavailable")?.revert(self, id)
    }

    fn get_models(&self) -> Result<Value> {
        let p = self.projector.lock().unwrap();
        Ok(extract_models_with_meta(
            &p.config_options,
            self.harness,
            &p.model_meta,
        ))
    }

    fn compact(&self, _instructions: Option<&str>) -> Result<Value> {
        if self.harness == HarnessId::Grok {
            return grok::compact(&self.rpc, &self.session_id());
        }
        anyhow::bail!("Compaction is not supported for this harness")
    }

    fn get_stats(&self) -> Result<Value> {
        let (sid, sref) = (self.session_id(), self.session_ref());
        let api = self.opencode.lock().unwrap().clone();
        if let Some(api) = api {
            api.restore_stats_async(
                self.projector.clone(),
                self.event_tx.clone(),
                sid.clone(),
                sref.clone(),
            );
        }
        Ok(self.projector.lock().unwrap().build_stats(&sid, &sref))
    }

    fn set_model(&self, provider: &Value, model_id: &Value) -> Result<Value> {
        let prov = provider.as_str().unwrap_or_default();
        let id = model_id.as_str().context("Model id required")?;
        let (config_id, value) = {
            let p = self.projector.lock().unwrap();
            let opt =
                find_model_option(&p.config_options).context("Model selection unsupported")?;
            let config_id = opt["id"].as_str().unwrap_or("model").to_owned();
            let qualified = format!("{prov}/{id}");
            // A provider-qualified ID may itself contain slashes. Prefer the
            // complete match even if a different provider offers the bare ID.
            let options = opt["options"].as_array().into_iter().flatten();
            let matched = if options.clone().any(|c| c["value"] == qualified) {
                qualified
            } else if options.into_iter().any(|c| c["value"] == id) {
                id.to_owned()
            } else {
                qualified
            };
            (config_id, matched)
        };
        self.set_config_option(&config_id, &value)
    }

    fn set_config_option(&self, option_id: &str, value: &str) -> Result<Value> {
        if self.harness == HarnessId::OpenCode && option_id == opencode::permissions::OPTION {
            return self.set_session_permissions(value);
        }
        if self.harness == HarnessId::Grok && option_id == grok::PERMISSION_OPTION {
            return grok::set_permission_mode(self, value);
        }
        let sid = self.session_id();
        let next_options = if self.harness == HarnessId::Grok && option_id == "mode" {
            grok::set_mode(self, value)?
        } else {
            let result = self.rpc.request(
                "session/set_config_option",
                json!({
                    "sessionId": sid,
                    "configId": option_id,
                    "value": value,
                }),
                Some(CONFIG_TIMEOUT),
            );
            match result {
                Ok(res) => {
                    let extracted = extract_config_options(&res);
                    if extracted.as_array().is_some_and(|a| !a.is_empty()) {
                        let prev = self.projector.lock().unwrap().config_options.clone();
                        merge_config_options(&prev, extracted)
                    } else {
                        switch::patch_option_value(
                            self.projector.lock().unwrap().config_options.clone(),
                            option_id,
                            value,
                        )
                    }
                }
                Err(err) if option_id == "mode" => {
                    // Fallback for older ACP servers that expose `session/set_mode`.
                    self.rpc
                        .request(
                            "session/set_mode",
                            json!({"sessionId": sid, "modeId": value}),
                            Some(CONFIG_TIMEOUT),
                        )
                        .map_err(|_| err)?;
                    switch::patch_option_value(
                        self.projector.lock().unwrap().config_options.clone(),
                        "mode",
                        value,
                    )
                }
                Err(err) => return Err(err),
            }
        };
        let next_options = {
            let mut p = self.projector.lock().unwrap();
            p.config_options = next_options;
            p.sync_model_context_window();
            p.visible_options()
        };
        let _ = self.event_tx.send(BridgeItem::Event(json!({
            "type": "config_options_changed",
            "configOptions": next_options,
        })));
        Ok(next_options)
    }

    fn reply_dialog(&self, response: Value) -> Result<()> {
        let id = response["id"].as_str().context("Permission id required")?;
        let rpc_id = self
            .pending_permissions
            .lock()
            .unwrap()
            .remove(id)
            .context("Permission request already answered")?;
        let outcome = if response["cancelled"] == true {
            json!({"outcome": {"outcome": "cancelled"}})
        } else if let Some(option_id) = response["value"].as_str() {
            json!({"outcome": {"outcome": "selected", "optionId": option_id}})
        } else {
            json!({"outcome": {"outcome": "cancelled"}})
        };
        self.rpc.respond_result(rpc_id, outcome)
    }

    fn stop(&self) {
        self.discard_blank();
        if self.native_close && !self.rpc.ended() {
            let sid = self.session_id();
            if !sid.is_empty() {
                let _ = self.rpc.request(
                    "session/close",
                    json!({"sessionId": sid}),
                    Some(Duration::from_secs(1)),
                );
            }
        }
        self.rpc.stop();
        // Unblock any pending permission dialogs cleanly when shutting down.
        self.pending_permissions.lock().unwrap().clear();
    }

    fn ended(&self) -> bool {
        self.rpc.ended()
    }

    fn delete_remote(&self) -> Result<()> {
        self.blank_id.lock().unwrap().take();
        if self.harness == HarnessId::Grok {
            let _ = grok::delete_remote_session(&self.executable, &self.cwd, &self.session_id());
            return Ok(());
        }
        if self.native_delete && !self.rpc.ended() {
            let _ = self.rpc.request(
                "session/delete",
                json!({"sessionId": self.session_id()}),
                Some(LIST_TIMEOUT),
            );
        }
        Ok(())
    }

    fn rename_remote(&self, name: &str) -> Result<()> {
        if self.harness == HarnessId::Grok && !self.rpc.ended() {
            grok::rename(&self.rpc, &self.session_id(), name)?;
            self.projector.lock().unwrap().session_name = Some(name.to_owned());
        }
        Ok(())
    }

    fn switch_session(&self, existing_id: Option<&str>) -> Result<Option<SwitchedSession>> {
        switch::switch_session(self, existing_id)
    }

    fn stderr_tail(&self) -> String {
        self.rpc.stderr_tail()
    }
}
