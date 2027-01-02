//! Tracks unsolicited OpenCode ACP turns started by background shells or child
//! subagents after `session/prompt` has already returned.
use super::*;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum TurnKind {
    Foreground,
    Background,
}

#[derive(Clone, Copy)]
struct PollConfig {
    quiet_before_poll_ms: u64,
    min_poll: Duration,
    max_poll: Duration,
    sleep_step: Duration,
}

#[cfg(not(test))]
const DEFAULT_POLL: PollConfig = PollConfig {
    quiet_before_poll_ms: 1500,
    min_poll: Duration::from_secs(2),
    max_poll: Duration::from_secs(5),
    sleep_step: Duration::from_millis(250),
};

#[derive(Clone)]
pub(super) struct TurnContext {
    // The bridge waits for EOF. It must not keep a failed startup alive.
    pub rpc: std::sync::Weak<AcpRpc>,
    pub projector: Arc<Mutex<AcpProjector>>,
    pub streaming: Arc<AtomicBool>,
    pub active_turn: Arc<Mutex<Option<ActiveTurn>>>,
    pub last_activity: Arc<AtomicU64>,
    pub pending_permissions: Arc<Mutex<HashMap<String, Value>>>,
    pub event_tx: mpsc::SyncSender<BridgeItem>,
    pub index: Arc<SessionIndex>,
    pub session_slot: Arc<Mutex<String>>,
    pub session_ref: Arc<Mutex<String>>,
    pub opencode: Arc<Mutex<Option<opencode::OpenCode>>>,
    pub created_at: Arc<Mutex<String>>,
    pub harness: HarnessId,
    pub cwd: String,
}

impl TurnContext {
    pub(super) fn new(
        rpc: &Arc<AcpRpc>,
        harness: HarnessId,
        cwd: String,
        existing_session_id: Option<&str>,
        index: Arc<SessionIndex>,
        event_tx: mpsc::SyncSender<BridgeItem>,
    ) -> Self {
        Self {
            rpc: Arc::downgrade(rpc),
            projector: Arc::new(Mutex::new(AcpProjector::new(harness))),
            streaming: Arc::new(AtomicBool::new(false)),
            active_turn: Arc::new(Mutex::new(None)),
            last_activity: Arc::new(AtomicU64::new(0)),
            pending_permissions: Arc::new(Mutex::new(HashMap::new())),
            event_tx,
            index,
            session_slot: Arc::new(Mutex::new(
                existing_session_id.unwrap_or_default().to_owned(),
            )),
            session_ref: Arc::new(Mutex::new(String::new())),
            opencode: Arc::new(Mutex::new(None)),
            created_at: Arc::new(Mutex::new(now_iso())),
            harness,
            cwd,
        }
    }

    pub(super) fn from_backend(b: &AcpBackend) -> Self {
        Self {
            rpc: Arc::downgrade(&b.rpc),
            projector: b.projector.clone(),
            streaming: b.streaming.clone(),
            active_turn: b.active_turn.clone(),
            last_activity: b.last_activity.clone(),
            pending_permissions: b.pending_permissions.clone(),
            event_tx: b.event_tx.clone(),
            index: b.index.clone(),
            session_slot: b.session_slot.clone(),
            session_ref: b.session_ref.clone(),
            opencode: b.opencode.clone(),
            created_at: b.created_at.clone(),
            harness: b.harness,
            cwd: b.cwd.clone(),
        }
    }
}

pub(super) fn now_ms_u64() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

pub(super) fn maybe_start(ctx: &TurnContext, params: &Value) {
    if ctx.streaming.load(SeqCst) {
        return;
    }
    if !ctx.projector.lock().unwrap().is_live_activity(params) {
        return;
    }
    let started = Instant::now();
    let opencode = {
        let mut active = ctx.active_turn.lock().unwrap();
        if active.is_some() {
            return;
        }
        ctx.last_activity.store(now_ms_u64(), Ordering::Release);
        let api = ctx.opencode.lock().unwrap().clone();
        let path = ctx.session_ref.lock().unwrap().clone();
        let steps = api.as_ref().map(|api| {
            api.watch_steps_with(
                Arc::downgrade(&ctx.active_turn),
                Arc::downgrade(&ctx.projector),
                ctx.event_tx.clone(),
                path,
                started,
            )
        });
        *active = Some(ActiveTurn {
            started,
            kind: TurnKind::Background,
            steps,
        });
        ctx.streaming.store(true, SeqCst);
        let start_events = ctx.projector.lock().unwrap().begin_background_turn();
        for ev in start_events {
            let _ = ctx.event_tx.send(BridgeItem::Event(ev));
        }
        api
    };
    if let Some(api) = opencode.filter(|api| api.has_session_get()) {
        spawn_watcher(ctx.clone(), api, started, poll_config());
    }
}

fn spawn_watcher(
    ctx: TurnContext,
    api: opencode::OpenCode,
    started: Instant,
    config: PollConfig,
) {
    thread::spawn(move || {
        let is_current = || {
            ctx.rpc.upgrade().is_some_and(|rpc| !rpc.ended())
                && ctx
                    .active_turn
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|t| t.started == started && t.kind == TurnKind::Background)
        };
        let mut poll_interval = config.min_poll;
        loop {
            let mut slept = Duration::ZERO;
            while slept < poll_interval {
                if !is_current() {
                    return;
                }
                let step = config.sleep_step.min(poll_interval - slept);
                thread::sleep(step);
                slept += step;
            }
            if !is_current() {
                return;
            }
            let now = now_ms_u64();
            if now.saturating_sub(ctx.last_activity.load(Ordering::Acquire))
                < config.quiet_before_poll_ms
            {
                poll_interval = config.min_poll;
                continue;
            }
            if !ctx.pending_permissions.lock().unwrap().is_empty() {
                continue;
            }
            let check_at = now_ms_u64();
            let Some(info) = api.session_info() else {
                continue;
            };
            let Some((idle, outcome)) = opencode::OpenCode::is_session_idle(&info) else {
                continue;
            };
            if !idle {
                poll_interval = (poll_interval + Duration::from_secs(1)).min(config.max_poll);
                continue;
            }
            if ctx.last_activity.load(Ordering::Acquire) > check_at
                || !ctx.pending_permissions.lock().unwrap().is_empty()
            {
                poll_interval = config.min_poll;
                continue;
            }
            let Some(rpc) = ctx.rpc.upgrade() else { return };
            rpc.flush_updates();
            drop(rpc);
            if ctx.last_activity.load(Ordering::Acquire) > check_at {
                poll_interval = config.min_poll;
                continue;
            }
            let aborted = outcome == Some("interrupted");
            let rows = if aborted {
                None
            } else {
                api.response_rows(&ctx.projector)
            };
            let err_msg = (outcome == Some("failed")).then(|| {
                rows.as_deref()
                    .and_then(opencode::OpenCode::idle_error_message)
                    .unwrap_or_else(|| "OpenCode turn failed".to_owned())
            });
            if finish(
                &ctx,
                started,
                aborted,
                err_msg.as_deref(),
                Some(info),
                rows,
                Some(check_at),
            ) {
                return;
            }
            poll_interval = config.min_poll;
        }
    });
}

pub(super) fn finish(
    ctx: &TurnContext,
    started: Instant,
    aborted: bool,
    err_msg: Option<&str>,
    session_info: Option<Value>,
    rows: Option<Vec<Value>>,
    require_quiet_at: Option<u64>,
) -> bool {
    {
        let mut active = ctx.active_turn.lock().unwrap();
        let matches = active
            .as_ref()
            .is_some_and(|t| t.started == started && t.kind == TurnKind::Background);
        if !matches {
            return false;
        }
        if let Some(check_at) = require_quiet_at {
            if ctx.last_activity.load(Ordering::Acquire) > check_at
                || !ctx.pending_permissions.lock().unwrap().is_empty()
            {
                return false;
            }
        }
        *active = None;
    }
    ctx.pending_permissions.lock().unwrap().clear();
    let sid = ctx.session_slot.lock().unwrap().clone();
    let session_ref = ctx.session_ref.lock().unwrap().clone();
    let has_info = session_info.is_some();
    let (end_events, name, count, first) = {
        let mut p = ctx.projector.lock().unwrap();
        if let Some(rows) = rows {
            p.match_responses(&rows);
        }
        if let Some(info) = &session_info {
            p.preview_usage(info);
        }
        let mut evs = p.finish_turn(aborted, err_msg, None);
        if has_info {
            let stats = p.build_stats(&sid, &session_ref);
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
    for ev in end_events {
        let _ = ctx.event_tx.send(BridgeItem::Event(ev));
    }
    ctx.streaming.store(false, SeqCst);
    ctx.index.upsert(
        IndexUpdate::Activity,
        AcpSessionRecord {
            path: session_ref,
            id: sid,
            harness_id: ctx.harness.as_str().to_owned(),
            cwd: ctx.cwd.clone(),
            name,
            created: ctx.created_at.lock().unwrap().clone(),
            modified: now_iso(),
            message_count: count,
            first_message: first,
        },
    );
    true
}

pub(super) fn abort(backend: &AcpBackend) -> Result<Value> {
    let sid = backend.session_id();
    let bg = backend
        .active_turn
        .lock()
        .unwrap()
        .as_ref()
        .filter(|t| t.kind == TurnKind::Background)
        .map(|t| t.started);
    backend
        .rpc
        .notify("session/cancel", json!({"sessionId": sid}))?;
    if let Some(started) = bg {
        if backend.native_close && backend.native_resume && !backend.rpc.ended() {
            let _ = backend.rpc.request(
                "session/close",
                json!({"sessionId": sid}),
                Some(CONFIG_TIMEOUT),
            );
            backend.rpc.flush_updates();
            let _ = backend.rpc.request(
                "session/resume",
                json!({"sessionId": sid, "cwd": backend.cwd, "mcpServers": []}),
                Some(SESSION_TIMEOUT),
            );
        }
        finish(
            &backend.turn_context(),
            started,
            true,
            None,
            None,
            None,
            None,
        );
    }
    Ok(Value::Null)
}

#[cfg(not(test))]
fn poll_config() -> PollConfig {
    DEFAULT_POLL
}

#[cfg(test)]
fn poll_config() -> PollConfig {
    PollConfig {
        quiet_before_poll_ms: 150,
        min_poll: Duration::from_millis(80),
        max_poll: Duration::from_millis(200),
        sleep_step: Duration::from_millis(25),
    }
}
