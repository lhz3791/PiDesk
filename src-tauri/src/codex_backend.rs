//! Native `SessionBackend` implementation for `codex app-server --stdio` (JSON-RPC 2.0).
use crate::{
    acp_rpc::{AcpIncoming, AcpRpc},
    backend::{SessionBackend, SwitchedSession},
    codex_project::{build_approval_response, project_approval, ApprovalKind, CodexProjector},
    harness::{codex_capabilities, HarnessId, SessionRef},
    rpc::Incoming,
    session_index::{now_iso, AcpSessionRecord, IndexUpdate, SessionIndex},
    stream_batch,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

mod batch;
mod branches;
#[cfg(test)]
mod tests;
mod threads;
mod turn;
pub(crate) use threads::is_writer_lock_error;
pub use threads::{delete_remote_session, rename_remote_session, sync_remote_sessions};
use turn::ActiveTurn;

const INIT_TIMEOUT: Duration = Duration::from_secs(15);
const SESSION_TIMEOUT: Duration = Duration::from_secs(20);
const LIST_TIMEOUT: Duration = Duration::from_secs(10);
const SYNC_TIMEOUT: Duration = Duration::from_secs(5);

enum BridgeItem {
    Event(Value),
    Dialog(Value),
    Closed,
}

struct PendingApproval {
    rpc_id: Value,
    kind: ApprovalKind,
    params: Value,
}

fn initialize_rpc(rpc: &AcpRpc, timeout: Duration) -> Result<Value> {
    let init = rpc.request(
        "initialize",
        json!({
            "clientInfo": {"name": "pidesk", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": true},
        }),
        Some(timeout),
    )?;
    rpc.notify("initialized", json!({}))?;
    Ok(init)
}

pub struct CodexBackend {
    executable: std::path::PathBuf,
    cwd: String,
    rpc: Arc<AcpRpc>,
    thread_slot: Arc<Mutex<String>>,
    loaded_threads: Mutex<HashSet<String>>,
    session_ref: Mutex<String>,
    capabilities: Mutex<Value>,
    created_fresh: AtomicBool,
    cleaned_up: AtomicBool,
    replaying: Arc<AtomicBool>,
    projector: Arc<Mutex<CodexProjector>>,
    turn: Arc<ActiveTurn>,
    pending_approvals: Arc<Mutex<HashMap<String, PendingApproval>>>,
    event_tx: mpsc::SyncSender<BridgeItem>,
    index: Arc<SessionIndex>,
    created_at: Mutex<String>,
}

impl CodexBackend {
    pub fn spawn(
        executable: &Path,
        cwd: &str,
        existing_thread_id: Option<&str>,
        index: Arc<SessionIndex>,
    ) -> Result<(Self, mpsc::Receiver<Incoming>)> {
        let (rpc, acp_rx) = AcpRpc::spawn(executable, &["app-server", "--stdio"], Path::new(cwd))?;
        let rpc = Arc::new(rpc);
        let projector = Arc::new(Mutex::new(CodexProjector::new()));
        let turn = Arc::new(ActiveTurn::default());
        let pending_approvals = Arc::new(Mutex::new(HashMap::<String, PendingApproval>::new()));
        let (bridge_tx, bridge_rx) = mpsc::sync_channel::<BridgeItem>(256);
        let (out_tx, out_rx) = mpsc::sync_channel::<Incoming>(128);

        let proj_reader = projector.clone();
        let turn_reader = turn.clone();
        let approvals_reader = pending_approvals.clone();
        // A failed initialize/resume must drop the RPC and close stdin even
        // while the reader is still waiting for the child to exit.
        let rpc_reader = Arc::downgrade(&rpc);
        let index_reader = index.clone();
        let tx_reader = bridge_tx.clone();
        let reader_cwd = cwd.to_owned();
        let created_at = now_iso();
        let reader_created = created_at.clone();
        let thread_slot = Arc::new(Mutex::new(
            existing_thread_id.unwrap_or_default().to_owned(),
        ));
        let reader_thread_slot = thread_slot.clone();
        let replaying = Arc::new(AtomicBool::new(true));
        let reader_replaying = replaying.clone();

        thread::spawn(move || {
            let mut next_perm: u64 = 1;
            for item in acp_rx {
                match item {
                    AcpIncoming::Notification { method, params } => {
                        if let Some(id) = params["threadId"].as_str() {
                            let own_id = reader_thread_slot.lock().unwrap();
                            if !own_id.is_empty() && *own_id != id {
                                continue;
                            }
                        }
                        if reader_replaying.load(SeqCst)
                            && !matches!(
                                method.as_str(),
                                "thread/tokenUsage/updated" | "thread/name/updated"
                            )
                        {
                            continue;
                        }
                        if method == "turn/started" {
                            if turn_reader.streaming() {
                                turn_reader.started(None, &params["turn"]);
                            } else {
                                // Do not block the reader thread or interrupt compaction turns.
                                continue;
                            }
                        }
                        let (events, settled) = proj_reader
                            .lock()
                            .unwrap()
                            .handle_notification(&method, &params);
                        // Enqueue turn-end events before unlocking the next turn or doing disk I/O.
                        for ev in events {
                            if tx_reader.send(BridgeItem::Event(ev)).is_err() {
                                return;
                            }
                        }
                        if settled {
                            approvals_reader.lock().unwrap().clear();
                            turn_reader.finish(None);
                            let tid = reader_thread_slot.lock().unwrap().clone();
                            if !tid.is_empty() {
                                let (name, count, first) = {
                                    let p = proj_reader.lock().unwrap();
                                    (
                                        p.session_name.clone(),
                                        p.message_count(),
                                        p.first_message.clone(),
                                    )
                                };
                                index_reader.upsert(
                                    IndexUpdate::Activity,
                                    AcpSessionRecord {
                                        path: SessionRef {
                                            harness: HarnessId::Codex,
                                            native_id: tid.clone(),
                                        }
                                        .format(),
                                        id: tid,
                                        harness_id: HarnessId::Codex.as_str().to_owned(),
                                        cwd: reader_cwd.clone(),
                                        name,
                                        created: reader_created.clone(),
                                        modified: now_iso(),
                                        message_count: count,
                                        first_message: first,
                                    },
                                );
                            }
                        }
                    }
                    AcpIncoming::ServerRequest {
                        rpc_id,
                        method,
                        params,
                    } => {
                        if let Some(kind) = ApprovalKind::from_method(&method) {
                            let dialog_id = format!("codex-perm-{next_perm}");
                            next_perm += 1;
                            let req = project_approval(&dialog_id, kind, &params);
                            approvals_reader.lock().unwrap().insert(
                                dialog_id,
                                PendingApproval {
                                    rpc_id,
                                    kind,
                                    params,
                                },
                            );
                            if tx_reader.send(BridgeItem::Dialog(req)).is_err() {
                                return;
                            }
                        } else if let Some(rpc) = rpc_reader.upgrade() {
                            let _ = rpc.respond_error(
                                rpc_id,
                                -32601,
                                "Method not supported by client",
                            );
                        }
                    }
                    AcpIncoming::Barrier(ack) => {
                        let _ = ack.send(());
                    }
                    AcpIncoming::Stderr(_) => {
                        // `codex app-server` writes Rust tracing logs to stderr; keep them in
                        // `stderr_tail()` for crash/error context instead of spamming live toasts.
                    }
                    AcpIncoming::Closed => {
                        approvals_reader.lock().unwrap().clear();
                        if turn_reader.finish(None) {
                            let evs = proj_reader
                                .lock()
                                .unwrap()
                                .finish_turn(false, Some("Codex app-server exited"));
                            for ev in evs {
                                let _ = tx_reader.send(BridgeItem::Event(ev));
                            }
                        }
                        let _ = tx_reader.send(BridgeItem::Closed);
                        return;
                    }
                }
            }
            let _ = tx_reader.send(BridgeItem::Closed);
        });

        batch::spawn(bridge_rx, out_tx);
        initialize_rpc(&rpc, INIT_TIMEOUT)?;

        let thread_id = threads::open(&rpc, &projector, cwd, existing_thread_id, true)?;
        *thread_slot.lock().unwrap() = thread_id.clone();
        replaying.store(false, SeqCst);
        let session_ref = SessionRef {
            harness: HarnessId::Codex,
            native_id: thread_id,
        }
        .format();

        let mode = projector.lock().unwrap().history_mode.clone();
        let capabilities = branches::capabilities(executable, mode.as_deref());
        let backend = Self {
            executable: executable.to_owned(),
            cwd: cwd.to_owned(),
            rpc,
            thread_slot,
            loaded_threads: Mutex::new(HashSet::from([session_ref.clone()])),
            session_ref: Mutex::new(session_ref),
            capabilities: Mutex::new(capabilities),
            created_fresh: AtomicBool::new(existing_thread_id.is_none()),
            cleaned_up: AtomicBool::new(false),
            replaying,
            projector,
            turn,
            pending_approvals,
            event_tx: bridge_tx,
            index,
            created_at: Mutex::new(created_at),
        };
        backend.sync_index(IndexUpdate::Replay);
        Ok((backend, out_rx))
    }

    pub fn thread_id(&self) -> String {
        self.thread_slot.lock().unwrap().clone()
    }

    pub fn session_ref(&self) -> String {
        self.session_ref.lock().unwrap().clone()
    }

    fn sync_index(&self, source: IndexUpdate) {
        let (name, count, first) = {
            let p = self.projector.lock().unwrap();
            (
                p.session_name.clone(),
                p.message_count(),
                p.first_message.clone(),
            )
        };
        if count == 0 && !matches!(source, IndexUpdate::Revert) {
            return;
        }
        self.index.upsert(
            source,
            AcpSessionRecord {
                path: self.session_ref(),
                id: self.thread_id(),
                harness_id: HarnessId::Codex.as_str().to_owned(),
                cwd: self.cwd.clone(),
                name,
                created: self.created_at.lock().unwrap().clone(),
                modified: now_iso(),
                message_count: count,
                first_message: first,
            },
        );
    }

    fn build_state(&self) -> Value {
        let p = self.projector.lock().unwrap();
        let mut state = json!({
            "sessionId": self.thread_id(),
            "sessionFile": self.session_ref(),
            "thinkingLevel": p.current_thinking_level(),
            "isStreaming": self.turn.streaming(),
            "isCompacting": false,
            "autoCompactionEnabled": false,
            "messageCount": p.message_count(),
            "pendingMessageCount": 0,
            "configOptions": p.build_config_options(),
        });
        if let Some(model) = p.current_model() {
            state["model"] = model;
        }
        if let Some(name) = &p.session_name {
            state["sessionName"] = Value::String(name.clone());
        }
        state
    }
}

impl SessionBackend for CodexBackend {
    fn capabilities(&self) -> Value {
        self.capabilities.lock().unwrap().clone()
    }

    fn state(&self) -> Result<Value> {
        ensure!(!self.rpc.ended(), "Codex app-server is not running");
        Ok(self.build_state())
    }

    fn probe_state(&self) -> Result<Value> {
        self.state()
    }

    fn prompt(&self, cmd: Value) -> Result<Value> {
        self.start_turn(cmd)
    }

    fn steer(&self, cmd: Value) -> Result<Value> {
        self.steer_turn(cmd)
    }

    fn abort(&self) -> Result<Value> {
        if let Ok(tid) = self.turn.id() {
            let _ = self.rpc.request(
                "turn/interrupt",
                json!({"threadId": self.thread_id(), "turnId": tid}),
                Some(SYNC_TIMEOUT),
            );
        }
        Ok(Value::Null)
    }

    fn get_messages(&self) -> Result<Value> {
        // Move the snapshot into the response without serializing it a second time.
        let mut reply = json!({});
        reply["messages"] = self.projector.lock().unwrap().messages();
        Ok(reply)
    }

    fn fork_messages(&self) -> Result<Value> {
        Ok(self.projector.lock().unwrap().fork_messages())
    }

    fn fork(&self, id: &str) -> Result<Value> {
        self.branch(id, true)
    }

    fn revert(&self, id: &str) -> Result<Value> {
        self.branch(id, false)
    }

    fn get_models(&self) -> Result<Value> {
        Ok(self.projector.lock().unwrap().extract_models())
    }

    fn get_stats(&self) -> Result<Value> {
        let (tid, sref) = (self.thread_id(), self.session_ref());
        Ok(self.projector.lock().unwrap().build_stats(&tid, &sref))
    }

    fn compact(&self, _instructions: Option<&str>) -> Result<Value> {
        ensure!(!self.rpc.ended(), "Codex app-server is not running");
        self.rpc.request(
            "thread/compact/start",
            json!({"threadId": self.thread_id()}),
            Some(SESSION_TIMEOUT),
        )?;
        Ok(json!({"ok": true}))
    }

    fn set_model(&self, _provider: &Value, model_id: &Value) -> Result<Value> {
        let id = model_id.as_str().context("Model id required")?;
        self.set_config_option("model", id)
    }

    fn set_config_option(&self, option_id: &str, value: &str) -> Result<Value> {
        let next_options = {
            let mut p = self.projector.lock().unwrap();
            p.set_config_option(option_id, value);
            p.build_config_options()
        };
        let _ = self.event_tx.send(BridgeItem::Event(json!({
            "type": "config_options_changed",
            "configOptions": next_options,
        })));
        Ok(next_options)
    }

    fn reply_dialog(&self, response: Value) -> Result<()> {
        let id = response["id"].as_str().context("Approval id required")?;
        let pending = self
            .pending_approvals
            .lock()
            .unwrap()
            .remove(id)
            .context("Approval request already answered")?;
        let result = build_approval_response(pending.kind, &pending.params, &response);
        self.rpc.respond_result(pending.rpc_id, result)
    }

    fn stop(&self) {
        if !self.cleaned_up.swap(true, SeqCst)
            && self.created_fresh.load(SeqCst)
            && !self.rpc.ended()
            && self.projector.lock().unwrap().message_count() == 0
        {
            let (tid, sref) = (self.thread_id(), self.session_ref());
            let _ = self.rpc.request(
                "thread/delete",
                json!({"threadId": tid}),
                Some(Duration::from_secs(2)),
            );
            self.index.remove(&sref);
        }
        self.rpc.stop();
        self.pending_approvals.lock().unwrap().clear();
    }

    fn ended(&self) -> bool {
        self.rpc.ended()
    }

    fn delete_remote(&self) -> Result<()> {
        if !self.rpc.ended() {
            let tid = self.thread_id();
            let res = self.rpc.request(
                "thread/delete",
                json!({"threadId": tid}),
                Some(SYNC_TIMEOUT),
            );
            if res.is_ok() {
                self.loaded_threads
                    .lock()
                    .unwrap()
                    .remove(&self.session_ref());
            } else {
                let _ = self.rpc.request(
                    "thread/archive",
                    json!({"threadId": tid}),
                    Some(SYNC_TIMEOUT),
                );
            }
        }
        Ok(())
    }

    fn rename_remote(&self, name: &str) -> Result<()> {
        if !self.rpc.ended() {
            let _ = self.rpc.request(
                "thread/name/set",
                json!({"threadId": self.thread_id(), "name": name}),
                Some(SYNC_TIMEOUT),
            );
        }
        Ok(())
    }

    fn switch_session(&self, existing_id: Option<&str>) -> Result<Option<SwitchedSession>> {
        threads::switch_thread(self, existing_id).map(Some)
    }

    fn holds_session_lock(&self, session_ref: &str) -> bool {
        self.loaded_threads.lock().unwrap().contains(session_ref)
    }

    fn stderr_tail(&self) -> String {
        self.rpc.stderr_tail()
    }
}
