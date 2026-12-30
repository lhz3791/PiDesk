//! Per-connection E2EE session state machine shared by LAN and relay transports.
use super::{
    now_ms, protocol, save_config, ActiveConn, PairedDevice, RemoteHost, MAX_AUTH_FAILURES,
};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

enum ConnState {
    Initial,
    AwaitingClientAuth(protocol::PendingHostAuth),
    Established(Arc<Mutex<protocol::EstablishedSession>>),
}

pub struct RemoteConnection {
    conn_id: String,
    transport: String,
    max_frame_bytes: Option<usize>,
    host: Arc<RemoteHost>,
    out_tx: mpsc::SyncSender<String>,
    state: ConnState,
    closed: Arc<AtomicBool>,
    event_stop: Arc<AtomicBool>,
}

impl RemoteConnection {
    pub(crate) fn new(
        host: Arc<RemoteHost>,
        transport: &str,
        out_tx: mpsc::SyncSender<String>,
        max_frame_bytes: Option<usize>,
    ) -> Self {
        Self {
            conn_id: Uuid::new_v4().to_string(),
            transport: transport.to_owned(),
            max_frame_bytes,
            host,
            out_tx,
            state: ConnState::Initial,
            closed: Arc::new(AtomicBool::new(false)),
            event_stop: Arc::new(AtomicBool::new(false)),
        }
    }

    fn max_plain_bytes(&self) -> Option<usize> {
        self.max_frame_bytes.map(protocol::relay_plain_limit)
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(SeqCst)
    }

    pub fn close(&mut self) {
        if self.closed.swap(true, SeqCst) {
            return;
        }
        self.event_stop.store(true, SeqCst);
        let removed = self
            .host
            .runtime
            .lock()
            .unwrap()
            .active
            .remove(&self.conn_id)
            .is_some();
        if let Some(service) = self.host.service.lock().unwrap().upgrade() {
            service.on_remote_disconnect(&self.conn_id);
        }
        if removed {
            self.host.emit_status();
        }
    }

    fn send_raw(&self, text: String) -> bool {
        self.out_tx.try_send(text).is_ok()
    }

    pub fn on_frame(&mut self, text: &str) -> bool {
        if self.is_closed() {
            return false;
        }
        match &self.state {
            ConnState::Initial => self.handle_initial(text),
            ConnState::AwaitingClientAuth(_) => self.handle_client_auth(text),
            ConnState::Established(session) => self.handle_encrypted(session.clone(), text),
        }
    }

    fn handle_initial(&mut self, text: &str) -> bool {
        if self.host.is_locked_out() {
            let _ = self.send_raw(json!({"type": "auth_err", "error": "locked_out"}).to_string());
            return false;
        }
        let Ok(msg) = serde_json::from_str::<Value>(text) else {
            return false;
        };
        match msg["type"].as_str().unwrap_or_default() {
            "pair_req" => self.handle_pair_req(&msg),
            "hello" => self.handle_hello(&msg),
            _ => false,
        }
    }

    fn handle_pair_req(&mut self, msg: &Value) -> bool {
        let (host_id, host_name, host_pub) = {
            let cfg = self.host.config.lock().unwrap();
            (
                cfg.host_id.clone(),
                cfg.host_name.clone(),
                cfg.host_pub_key.clone(),
            )
        };
        let pair_code = {
            let mut rt = self.host.runtime.lock().unwrap();
            if let Some(p) = rt.pairing.as_ref() {
                if Instant::now() >= p.expires_at {
                    rt.pairing = None;
                    None
                } else {
                    Some(p.code.clone())
                }
            } else {
                None
            }
        };
        let Some(code) = pair_code else {
            let _ = self.send_raw(
                json!({"type": "pair_ack", "ok": false, "error": "no_active_pairing"}).to_string(),
            );
            return false;
        };
        match protocol::handle_pair_request(msg, &host_id, &host_name, &host_pub, &code) {
            Ok(protocol::HandshakeStep::Paired {
                device_id,
                device_name,
                device_pub,
                reply,
            }) => {
                let save_res = {
                    let mut cfg = self.host.config.lock().unwrap();
                    cfg.devices.retain(|d| d.device_id != device_id);
                    cfg.devices.push(PairedDevice {
                        device_id,
                        device_name,
                        device_pub,
                        paired_at: now_ms(),
                    });
                    save_config(&self.host.path, &cfg)
                };
                if save_res.is_err() {
                    return false;
                }
                self.host.runtime.lock().unwrap().pairing = None;
                self.host.emit_status();
                self.send_raw(reply)
            }
            Ok(protocol::HandshakeStep::Reject { reply, .. }) => {
                let mut rt = self.host.runtime.lock().unwrap();
                if let Some(p) = rt.pairing.as_mut() {
                    p.failures += 1;
                    if p.failures >= MAX_AUTH_FAILURES {
                        rt.pairing = None;
                    }
                }
                let _ = self.send_raw(reply);
                false
            }
            _ => false,
        }
    }

    fn handle_hello(&mut self, msg: &Value) -> bool {
        let Some(device_id) = msg["deviceId"].as_str() else {
            return false;
        };
        let (host_id, device) = {
            let cfg = self.host.config.lock().unwrap();
            let found = cfg
                .devices
                .iter()
                .find(|d| d.device_id == device_id)
                .cloned();
            (cfg.host_id.clone(), found)
        };
        let Some(device) = device else {
            self.host.record_auth_failure();
            let _ = self.send_raw(json!({"type": "auth_err", "error": "unauthorized"}).to_string());
            return false;
        };
        let host_secret = self.host.host_secret.lock().unwrap().clone();
        match protocol::handle_hello(
            msg,
            &host_id,
            &host_secret,
            &device.device_id,
            &device.device_name,
            &device.device_pub,
        ) {
            Ok(protocol::HandshakeStep::HelloAck { pending, reply }) => {
                self.state = ConnState::AwaitingClientAuth(pending);
                self.send_raw(reply)
            }
            _ => {
                self.host.record_auth_failure();
                let _ = self
                    .send_raw(json!({"type": "auth_err", "error": "handshake_failed"}).to_string());
                false
            }
        }
    }

    fn handle_client_auth(&mut self, text: &str) -> bool {
        let ConnState::AwaitingClientAuth(pending) =
            std::mem::replace(&mut self.state, ConnState::Initial)
        else {
            return false;
        };
        let Ok((session, ok_reply)) = pending.finish(text, || {
            let port = self
                .host
                .runtime
                .lock()
                .unwrap()
                .lan
                .as_ref()
                .map(|lan| lan.port);
            port.map(super::lan_addresses).unwrap_or_default()
        }) else {
            self.host.record_auth_failure();
            let _ = self.send_raw(json!({"type": "auth_err", "error": "auth_failed"}).to_string());
            return false;
        };
        if !self.send_raw(ok_reply) {
            return false;
        }
        let device_id = session.device_id.clone();
        let device_name = session.device_name.clone();
        let shared = Arc::new(Mutex::new(session));
        self.state = ConnState::Established(shared.clone());

        {
            let mut rt = self.host.runtime.lock().unwrap();
            rt.active.insert(
                self.conn_id.clone(),
                ActiveConn {
                    device_id,
                    device_name,
                    transport: self.transport.clone(),
                    connected_at: now_ms(),
                    close_flag: self.closed.clone(),
                },
            );
            rt.auth_failures = 0;
        }

        if let Some(service) = self.host.service.lock().unwrap().upgrade() {
            let (ev_tx, ev_rx) = mpsc::sync_channel::<Value>(256);
            service.events.add_remote_sink(self.conn_id.clone(), ev_tx);
            let out_tx = self.out_tx.clone();
            let max_plain = self.max_plain_bytes();
            let stop = self.event_stop.clone();
            let closed = self.closed.clone();
            thread::spawn(move || {
                while !stop.load(SeqCst) && !closed.load(SeqCst) {
                    match ev_rx.recv_timeout(Duration::from_millis(200)) {
                        Ok(frame) => {
                            let enc = shared.lock().unwrap().encrypt_event(&frame, max_plain);
                            let Ok(maybe_text) = enc else { break };
                            let Some(text) = maybe_text else { continue };
                            if out_tx.try_send(text).is_err() {
                                break;
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
            });
        }
        self.host.emit_status();
        true
    }

    fn handle_encrypted(
        &self,
        session: Arc<Mutex<protocol::EstablishedSession>>,
        text: &str,
    ) -> bool {
        let Ok(msg) = session.lock().unwrap().decrypt_json(text) else {
            return false;
        };
        let kind = msg["kind"].as_str().unwrap_or_default();
        match kind {
            "ping" => {
                let ts = msg["ts"].as_u64().unwrap_or(0);
                let enc = session
                    .lock()
                    .unwrap()
                    .encrypt_json(&json!({"kind": "pong", "ts": ts}));
                enc.map(|raw| self.send_raw(raw)).unwrap_or(false)
            }
            "send" => {
                let channel = msg["channel"].as_str().unwrap_or_default().to_owned();
                let mut args = msg["args"].clone();
                if let Some(sk) = msg["sessionKey"].as_str() {
                    if let Some(obj) = args.get_mut(0).and_then(Value::as_object_mut) {
                        obj.entry("sessionKey").or_insert_with(|| json!(sk));
                    }
                }
                if let Some(service) = self.host.service.lock().unwrap().upgrade() {
                    let _ = service.send_remote(&channel, &args);
                }
                true
            }
            "req" => {
                let id = msg["id"].as_str().unwrap_or_default().to_owned();
                let channel = msg["channel"].as_str().unwrap_or_default().to_owned();
                let args = msg["args"].clone();
                let session_key = msg["sessionKey"].as_str().map(str::to_owned);
                let Some(service) = self.host.service.lock().unwrap().upgrade() else {
                    return false;
                };
                let conn_id = self.conn_id.clone();
                let out_tx = self.out_tx.clone();
                let max_plain = self.max_plain_bytes();
                thread::spawn(move || {
                    let reply = match service.call_remote(
                        &conn_id,
                        &channel,
                        &args,
                        session_key.as_deref(),
                    ) {
                        Ok(data) => {
                            let mut f = json!({"kind": "reply", "id": id});
                            f["data"] = data;
                            f
                        }
                        Err(err) => {
                            json!({"kind": "reply", "id": id, "error": format!("{err:#}")})
                        }
                    };
                    if let Ok(raw) = session.lock().unwrap().encrypt_reply(&reply, max_plain) {
                        let _ = out_tx.try_send(raw);
                    }
                });
                true
            }
            _ => true,
        }
    }
}
