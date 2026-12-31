use super::*;
use crate::{acp_project::project_permission, acp_rpc::AcpIncoming, stream_batch};
use std::sync::atomic::Ordering;
use std::time::Instant;

pub(super) enum BridgeItem {
    Event(Value),
    Dialog(Value),
    Stderr(String),
    Closed,
}

pub(super) fn start(
    acp_rx: mpsc::Receiver<AcpIncoming>,
    bridge_rx: mpsc::Receiver<BridgeItem>,
    ctx: background::TurnContext,
) -> mpsc::Receiver<Incoming> {
    let (out_tx, out_rx) = mpsc::sync_channel::<Incoming>(128);

    // Reader adapter: converts ACP notifications and reverse permission calls
    // into canonical PiDesk events and dialogs on `ctx.event_tx`.
    let proj_reader = ctx.projector.clone();
    let perms_reader = ctx.pending_permissions.clone();
    // Keep only a weak handle so a failed startup/resume still drops AcpRpc and stops the child.
    let rpc_reader = Arc::downgrade(&ctx.rpc);
    let streaming_reader = ctx.streaming.clone();
    let reader_turn = ctx.active_turn.clone();
    let session_reader = ctx.session_slot.clone();
    let tx_reader = ctx.event_tx.clone();
    thread::spawn(move || {
        let mut next_perm: u64 = 1;
        let finish_on_close = || {
            let should_finish = reader_turn.lock().unwrap().take().is_some();
            if should_finish && streaming_reader.load(SeqCst) {
                perms_reader.lock().unwrap().clear();
                let evs = proj_reader.lock().unwrap().finish_turn(
                    false,
                    Some("ACP process exited"),
                    None,
                );
                for ev in evs {
                    let _ = tx_reader.send(BridgeItem::Event(ev));
                }
                streaming_reader.store(false, SeqCst);
            } else {
                perms_reader.lock().unwrap().clear();
            }
        };
        for item in acp_rx {
            match item {
                AcpIncoming::Notification { method, params } => {
                    let is_grok_note = method == "_x.ai/session_notification";
                    if method != "session/update" && !is_grok_note {
                        continue;
                    }
                    if let Some(sid) = params["sessionId"].as_str() {
                        let own_id = session_reader.lock().unwrap();
                        if !own_id.is_empty() && *own_id != sid {
                            continue;
                        }
                    }
                    if !is_grok_note && !ctx.streaming.load(SeqCst) {
                        let replaying = proj_reader.lock().unwrap().replaying;
                        if !replaying {
                            background::maybe_start(&ctx, &params);
                        }
                    }
                    let mut p = proj_reader.lock().unwrap();
                    if !is_grok_note && !p.replaying && p.is_live_activity(&params) {
                        ctx.last_activity
                            .store(background::now_ms_u64(), Ordering::Release);
                    }
                    let mut events = if is_grok_note {
                        if p.harness() == HarnessId::Grok {
                            p.handle_grok_notification(&params)
                        } else {
                            Vec::new()
                        }
                    } else {
                        p.handle_update(&params)
                    };
                    let emit_stats = !p.replaying
                        && ((method == "session/update"
                            && params["update"]["sessionUpdate"] == "usage_update")
                            || (is_grok_note
                                && params["update"]["sessionUpdate"] == "auto_compact_completed"));
                    if emit_stats {
                        let sid = session_reader.lock().unwrap();
                        let path = SessionRef {
                            harness: p.harness(),
                            native_id: sid.clone(),
                        }
                        .format();
                        events.push(
                            json!({"type":"session_stats","stats":p.build_stats(&sid, &path)}),
                        );
                    }
                    drop(p);
                    // A pending steering RPC can hold the turn lock. Never stall ACP
                    // notifications for an optional local statistics refresh.
                    if events
                        .iter()
                        .any(|e| e["type"] == "response_usage" || e["type"] == "tool_execution_end")
                    {
                        if let Ok(active) = reader_turn.try_lock() {
                            if let Some(tx) = active.as_ref().and_then(|turn| turn.steps.as_ref()) {
                                let _ = tx.try_send(());
                            }
                        }
                    }
                    for ev in events {
                        if tx_reader.send(BridgeItem::Event(ev)).is_err() {
                            return;
                        }
                    }
                }
                AcpIncoming::ServerRequest {
                    rpc_id,
                    method,
                    params,
                } => {
                    if method == "session/request_permission" {
                        let dialog_id = format!("acp-perm-{next_perm}");
                        next_perm += 1;
                        perms_reader
                            .lock()
                            .unwrap()
                            .insert(dialog_id.clone(), rpc_id);
                        let req = project_permission(&dialog_id, &params);
                        if tx_reader.send(BridgeItem::Dialog(req)).is_err() {
                            return;
                        }
                    } else if let Some(rpc_live) = rpc_reader.upgrade() {
                        // Reply immediately to unsupported reverse RPCs (e.g., fs/*, terminal/*)
                        // so the agent can fall back or fail gracefully instead of hanging.
                        let _ = rpc_live.respond_error(
                            rpc_id,
                            -32601,
                            "Method not supported by client",
                        );
                    }
                }
                AcpIncoming::Barrier(ack) => {
                    let _ = ack.send(());
                }
                AcpIncoming::Stderr(line) => {
                    if !proj_reader.lock().unwrap().replaying
                        && tx_reader.send(BridgeItem::Stderr(line)).is_err()
                    {
                        return;
                    }
                }
                AcpIncoming::Closed => {
                    finish_on_close();
                    let _ = tx_reader.send(BridgeItem::Closed);
                    return;
                }
            }
        }
        finish_on_close();
        let _ = tx_reader.send(BridgeItem::Closed);
    });

    // Batching thread: reuses `stream_batch` so ACP prose/tool deltas get the
    // exact same WebKitGTK backpressure coalescing as native Pi sessions.
    thread::spawn(move || {
        let mut waiting_for_token = true;
        while let Ok(first) = bridge_rx.recv() {
            match first {
                BridgeItem::Dialog(req) => {
                    if out_tx.send(Incoming::Dialog(req)).is_err() {
                        return;
                    }
                }
                BridgeItem::Stderr(line) => {
                    if out_tx.send(Incoming::Stderr(line)).is_err() {
                        return;
                    }
                }
                BridgeItem::Closed => {
                    let _ = out_tx.send(Incoming::Closed);
                    return;
                }
                BridgeItem::Event(first_ev) => {
                    let until = Instant::now() + stream_batch::window(&first_ev);
                    let mut batch = Vec::new();
                    let mut received = 0;
                    let mut deferred: Option<BridgeItem> = None;
                    let mut next = Some(first_ev);
                    while let Some(record) = next {
                        if record["type"] == "message_start" {
                            waiting_for_token = true;
                        }
                        let first_token = waiting_for_token && stream_batch::has_token(&record);
                        let boundary = stream_batch::boundary(&record);
                        if first_token {
                            waiting_for_token = false;
                        }
                        stream_batch::push(&mut batch, record);
                        received += 1;
                        if first_token || boundary || received >= 128 || Instant::now() >= until {
                            break;
                        }
                        match bridge_rx
                            .recv_timeout(until.saturating_duration_since(Instant::now()))
                        {
                            Ok(BridgeItem::Event(ev)) => next = Some(ev),
                            Ok(other) => {
                                deferred = Some(other);
                                break;
                            }
                            Err(_) => break,
                        }
                    }
                    if !batch.is_empty() && out_tx.send(Incoming::Batch(batch)).is_err() {
                        return;
                    }
                    if let Some(item) = deferred {
                        match item {
                            BridgeItem::Dialog(req) => {
                                if out_tx.send(Incoming::Dialog(req)).is_err() {
                                    return;
                                }
                            }
                            BridgeItem::Stderr(line) => {
                                if out_tx.send(Incoming::Stderr(line)).is_err() {
                                    return;
                                }
                            }
                            BridgeItem::Closed => {
                                let _ = out_tx.send(Incoming::Closed);
                                return;
                            }
                            BridgeItem::Event(_) => {}
                        }
                    }
                }
            }
        }
    });

    out_rx
}

pub(super) struct PromptJob {
    pub started: Instant,
    pub rpc: Arc<AcpRpc>,
    pub sid: String,
    pub blocks: Vec<Value>,
    pub projector: Arc<Mutex<AcpProjector>>,
    pub streaming: Arc<AtomicBool>,
    pub active_turn: Arc<Mutex<Option<ActiveTurn>>>,
    pub pending_permissions: Arc<Mutex<HashMap<String, Value>>>,
    pub event_tx: mpsc::SyncSender<BridgeItem>,
    pub index: Arc<SessionIndex>,
    pub session_ref: String,
    pub harness: HarnessId,
    pub cwd: String,
    pub created_at: String,
    pub opencode: Option<opencode::OpenCode>,
}

pub(super) fn spawn_prompt(job: PromptJob) {
    thread::spawn(move || {
        let outcome = job.rpc.request(
            "session/prompt",
            json!({"sessionId": job.sid, "prompt": job.blocks}),
            None,
        );
        // Guarantee every `session/update` emitted before the RPC response
        // has been projected into `bridge_tx` before sending `agent_settled`.
        job.rpc.flush_updates();
        {
            let mut active = job.active_turn.lock().unwrap();
            if !active.as_ref().is_some_and(|turn| {
                turn.started == job.started && turn.kind == background::TurnKind::Foreground
            }) {
                return;
            }
            *active = None;
        }
        job.pending_permissions.lock().unwrap().clear();
        let (aborted, err_msg, usage, meta_context) = match outcome {
            Ok(result) => (
                result["stopReason"] == "cancelled",
                None,
                result
                    .get("usage")
                    .or_else(|| result.get("_meta").and_then(|m| m.get("usage")))
                    .cloned(),
                result["_meta"]["totalTokens"].as_u64(),
            ),
            Err(err) => (false, Some(err.to_string()), None, None),
        };
        if !aborted && err_msg.is_none() {
            if let Some(rows) = job
                .opencode
                .and_then(|api| api.response_rows(&job.projector))
            {
                job.projector.lock().unwrap().match_responses(&rows);
            }
        }
        let (end_events, name, count, first) = {
            let mut p = job.projector.lock().unwrap();
            if let Some(used) = meta_context {
                p.note_context_used(used);
            }
            let mut evs = p.finish_turn(aborted, err_msg.as_deref(), usage.as_ref());
            if job.harness == HarnessId::Grok {
                let stats = p.build_stats(&job.sid, &job.session_ref);
                let pos = evs.len().saturating_sub(1);
                evs.insert(pos, json!({"type": "session_stats", "stats": stats}));
            }
            (
                evs,
                p.session_name.clone(),
                p.message_count(),
                p.first_message.clone(),
            )
        };
        // Enqueue turn-end events before unlocking the next turn or doing disk I/O.
        for ev in end_events {
            let _ = job.event_tx.send(BridgeItem::Event(ev));
        }
        job.streaming.store(false, SeqCst);
        job.index.upsert(
            IndexUpdate::Activity,
            AcpSessionRecord {
                path: job.session_ref,
                id: job.sid,
                harness_id: job.harness.as_str().to_owned(),
                cwd: job.cwd,
                name,
                created: job.created_at,
                modified: now_iso(),
                message_count: count,
                first_message: first,
            },
        );
    });
}
