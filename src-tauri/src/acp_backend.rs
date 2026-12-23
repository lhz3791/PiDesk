//! Generic `SessionBackend` implementation for any curated ACP harness
//! (`opencode acp`, `gemini --acp`, `claude-agent-acp`, `codex-acp`).
mod bridge;
mod list;
mod opencode;
mod standby;
mod switch;
#[cfg(test)]
mod tests;

use bridge::BridgeItem;
pub use list::sync_remote_sessions;
pub use opencode::delete_remote_session;
pub(crate) use standby::{Reservation, Standby};

use crate::{
    acp_project::{
        capabilities_from_init, current_model, current_thinking_level, extract_config_options,
        extract_models, find_model_option, AcpProjector,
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
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};

const INIT_TIMEOUT: Duration = Duration::from_secs(15);
const SESSION_TIMEOUT: Duration = Duration::from_secs(20);
const CONFIG_TIMEOUT: Duration = Duration::from_secs(10);
const LIST_TIMEOUT: Duration = Duration::from_secs(5);

pub struct AcpBackend {
    harness: HarnessId,
    executable: PathBuf,
    cwd: String,
    rpc: Arc<AcpRpc>,
    session_slot: Arc<Mutex<String>>,
    session_ref: Mutex<String>,
    capabilities: Mutex<Value>,
    native_delete: bool,
    opencode: Mutex<Option<opencode::OpenCode>>,
    created_fresh: AtomicBool,
    cleaned_up: AtomicBool,
    projector: Arc<Mutex<AcpProjector>>,
    streaming: Arc<AtomicBool>,
    turn_settled: Arc<Mutex<bool>>,
    pending_permissions: Arc<Mutex<HashMap<String, Value>>>,
    event_tx: mpsc::SyncSender<BridgeItem>,
    index: Arc<SessionIndex>,
    created_at: Mutex<String>,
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
        let projector = Arc::new(Mutex::new(AcpProjector::new(harness)));
        let streaming = Arc::new(AtomicBool::new(false));
        let turn_settled = Arc::new(Mutex::new(true));
        let pending_permissions = Arc::new(Mutex::new(HashMap::<String, Value>::new()));
        let session_slot = Arc::new(Mutex::new(
            existing_session_id.unwrap_or_default().to_owned(),
        ));
        let (bridge_tx, out_rx) = bridge::start(
            &rpc,
            acp_rx,
            &projector,
            &pending_permissions,
            &streaming,
            &turn_settled,
            &session_slot,
        );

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
        let mut capabilities = capabilities_from_init(agent_caps);
        let can_load = agent_caps["loadSession"] == true;
        let native_delete = agent_caps["sessionCapabilities"]["delete"].is_object();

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
        if config_options.as_array().is_some_and(|a| !a.is_empty()) {
            projector.lock().unwrap().config_options = config_options;
        }

        let session_ref = SessionRef {
            harness,
            native_id: session_id.clone(),
        }
        .format();
        *session_slot.lock().unwrap() = session_id.clone();
        let created_at = now_iso();
        let backend = Self {
            harness,
            executable: executable.to_owned(),
            cwd: cwd.to_owned(),
            rpc,
            session_slot,
            session_ref: Mutex::new(session_ref.clone()),
            capabilities: Mutex::new(capabilities),
            native_delete,
            opencode: Mutex::new(opencode.clone()),
            created_fresh: AtomicBool::new(existing_session_id.is_none()),
            cleaned_up: AtomicBool::new(false),
            projector: projector.clone(),
            streaming,
            turn_settled,
            pending_permissions,
            event_tx: bridge_tx.clone(),
            index,
            created_at: Mutex::new(created_at),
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
        ensure!(!self.rpc.ended(), "ACP process is not running");
        ensure!(
            !self.streaming.swap(true, SeqCst),
            "Wait for the current response to finish"
        );
        let text = cmd["message"].as_str().unwrap_or_default().to_owned();
        let images = cmd.get("images").cloned();
        let mut blocks = vec![json!({"type": "text", "text": text})];
        if let Some(arr) = images.as_ref().and_then(Value::as_array) {
            for img in arr {
                if let (Some(data), Some(mime)) = (img["data"].as_str(), img["mimeType"].as_str()) {
                    blocks.push(json!({"type": "image", "data": data, "mimeType": mime}));
                }
            }
        }

        let start_events = self
            .projector
            .lock()
            .unwrap()
            .record_user_prompt(&text, images.as_ref());
        self.sync_index(IndexUpdate::Activity);
        for ev in start_events {
            let _ = self.event_tx.send(BridgeItem::Event(ev));
        }

        *self.turn_settled.lock().unwrap() = false;
        bridge::spawn_prompt(bridge::PromptJob {
            rpc: self.rpc.clone(),
            sid: self.session_id(),
            blocks,
            projector: self.projector.clone(),
            streaming: self.streaming.clone(),
            turn_settled: self.turn_settled.clone(),
            pending_permissions: self.pending_permissions.clone(),
            event_tx: self.event_tx.clone(),
            index: self.index.clone(),
            session_ref: self.session_ref(),
            harness: self.harness,
            cwd: self.cwd.clone(),
            created_at: self.created_at.lock().unwrap().clone(),
            opencode: self.opencode.lock().unwrap().clone(),
        });

        Ok(json!({"disposition": "started"}))
    }

    fn abort(&self) -> Result<Value> {
        self.rpc
            .notify("session/cancel", json!({"sessionId": self.session_id()}))?;
        Ok(Value::Null)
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
        Ok(extract_models(&p.config_options, self.harness))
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
            let matched = opt["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|c| c["value"].as_str())
                .find(|v| *v == qualified || *v == id)
                .map(str::to_owned)
                .unwrap_or(qualified);
            (config_id, matched)
        };
        self.set_config_option(&config_id, &value)
    }

    fn set_config_option(&self, option_id: &str, value: &str) -> Result<Value> {
        let sid = self.session_id();
        let result = self.rpc.request(
            "session/set_config_option",
            json!({
                "sessionId": sid,
                "configId": option_id,
                "value": value,
            }),
            Some(CONFIG_TIMEOUT),
        );
        let next_options = match result {
            Ok(res) => {
                let extracted = extract_config_options(&res);
                if extracted.as_array().is_some_and(|a| !a.is_empty()) {
                    extracted
                } else {
                    let mut opts = self.projector.lock().unwrap().config_options.clone();
                    if let Some(arr) = opts.as_array_mut() {
                        for opt in arr.iter_mut() {
                            if opt["id"] == option_id || (option_id == "mode" && opt["category"] == "mode") {
                                opt["currentValue"] = Value::String(value.to_owned());
                            }
                        }
                    }
                    opts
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
                let mut opts = self.projector.lock().unwrap().config_options.clone();
                if let Some(arr) = opts.as_array_mut() {
                    for opt in arr.iter_mut() {
                        if opt["id"] == "mode" || opt["category"] == "mode" {
                            opt["currentValue"] = Value::String(value.to_owned());
                        }
                    }
                }
                opts
            }
            Err(err) => return Err(err),
        };
        self.projector.lock().unwrap().config_options = next_options.clone();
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
        if !self.cleaned_up.swap(true, SeqCst)
            && self.created_fresh.load(SeqCst)
            && self.native_delete
            && !self.rpc.ended()
            && self.projector.lock().unwrap().message_count() == 0
        {
            let (sid, sref) = (self.session_id(), self.session_ref());
            let _ = self.rpc.request(
                "session/delete",
                json!({"sessionId": sid}),
                Some(Duration::from_secs(2)),
            );
            self.index.remove(&sref);
        }
        self.rpc.stop();
        // Unblock any pending permission dialogs cleanly when shutting down.
        self.pending_permissions.lock().unwrap().clear();
    }

    fn ended(&self) -> bool {
        self.rpc.ended()
    }

    fn delete_remote(&self) -> Result<()> {
        if self.native_delete && !self.rpc.ended() {
            let _ = self.rpc.request(
                "session/delete",
                json!({"sessionId": self.session_id()}),
                Some(LIST_TIMEOUT),
            );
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
