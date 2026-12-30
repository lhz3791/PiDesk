//! Stateless encrypted WebSocket relay router for PiDesk.
//! Only inspects routing envelopes (`op`, `hostId`, `connId`, `secret`).
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, Mutex},
};
use tokio_tungstenite::{
    accept_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
};
use uuid::Uuid;

const CHANNEL_CAPACITY: usize = 256;

#[derive(Clone)]
pub struct Config {
    pub bind: SocketAddr,
    pub secret: Option<String>,
    pub max_frame_bytes: usize,
    pub heartbeat: Duration,
}

type OutboundTx = mpsc::Sender<Message>;

struct HostEntry {
    session_id: u64,
    tx: OutboundTx,
    clients: HashMap<String, OutboundTx>,
}

#[derive(Default)]
struct State {
    hosts: HashMap<String, HostEntry>,
}

#[derive(Clone)]
pub struct Relay {
    config: Arc<Config>,
    state: Arc<Mutex<State>>,
    next_id: Arc<AtomicU64>,
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    let max_len = a.len().max(b.len());
    for i in 0..max_len {
        let ba = a.get(i).copied().unwrap_or(0);
        let bb = b.get(i).copied().unwrap_or(0);
        diff |= (ba ^ bb) as usize;
    }
    diff == 0
}

fn send_json(tx: &OutboundTx, value: Value) {
    let _ = tx.try_send(Message::Text(value.to_string().into()));
}

impl Relay {
    pub fn new(config: Config) -> Self {
        Self {
            config: Arc::new(config),
            state: Arc::new(Mutex::new(State::default())),
            next_id: Arc::new(AtomicU64::new(1)),
        }
    }

    fn authorized(&self, provided: Option<&str>) -> bool {
        match self.config.secret.as_deref() {
            None => true,
            Some(expected) => provided.is_some_and(|got| ct_eq(expected.as_bytes(), got.as_bytes())),
        }
    }

    pub async fn serve(&self, listener: TcpListener) -> std::io::Result<()> {
        loop {
            let (stream, _addr) = listener.accept().await?;
            let relay = self.clone();
            tokio::spawn(async move {
                relay.handle_socket(stream).await;
            });
        }
    }

    async fn handle_socket(&self, stream: TcpStream) {
        let _ = stream.set_nodelay(true);
        let mut ws_cfg = WebSocketConfig::default();
        ws_cfg.max_message_size = Some(self.config.max_frame_bytes);
        ws_cfg.max_frame_size = Some(self.config.max_frame_bytes);
        let Ok(ws) = accept_async_with_config(stream, Some(ws_cfg)).await else {
            return;
        };
        let (mut sink, mut stream) = ws.split();
        let (out_tx, mut out_rx) = mpsc::channel::<Message>(CHANNEL_CAPACITY);

        let writer = tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                if sink.send(msg).await.is_err() {
                    break;
                }
            }
            let _ = sink.close().await;
        });

        let first = tokio::time::timeout(Duration::from_secs(15), stream.next()).await;
        let Some(Ok(Message::Text(text))) = first.ok().flatten() else {
            writer.abort();
            return;
        };
        let Ok(msg) = serde_json::from_str::<Value>(&text) else {
            writer.abort();
            return;
        };
        if !self.authorized(msg["secret"].as_str()) {
            send_json(&out_tx, json!({"op": "error", "code": "unauthorized"}));
            drop(out_tx);
            let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
            return;
        }
        let op = msg["op"].as_str().unwrap_or_default();
        let host_id = msg["hostId"].as_str().unwrap_or_default().to_owned();
        if host_id.is_empty() || host_id.len() > 128 {
            send_json(&out_tx, json!({"op": "error", "code": "invalid_host"}));
            drop(out_tx);
            let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
            return;
        }

        match op {
            "register_host" => self.run_host(host_id, out_tx, stream).await,
            "connect" => self.run_client(host_id, out_tx, stream).await,
            _ => {
                send_json(&out_tx, json!({"op": "error", "code": "invalid_op"}));
                drop(out_tx);
            }
        }
        let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
    }

    async fn run_host(
        &self,
        host_id: String,
        out_tx: OutboundTx,
        mut stream: futures_util::stream::SplitStream<
            tokio_tungstenite::WebSocketStream<TcpStream>,
        >,
    ) {
        let session_id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let displaced = {
            let mut state = self.state.lock().await;
            state.hosts.insert(
                host_id.clone(),
                HostEntry {
                    session_id,
                    tx: out_tx.clone(),
                    clients: HashMap::new(),
                },
            )
        };
        if let Some(old) = displaced {
            for (_, client_tx) in old.clients {
                send_json(&client_tx, json!({"op": "host_offline"}));
            }
            drop(old.tx);
        }
        send_json(
            &out_tx,
            json!({"op": "registered", "maxFrameBytes": self.config.max_frame_bytes}),
        );

        let heartbeat = self.config.heartbeat;
        let idle_limit = heartbeat.saturating_mul(3);
        let mut last_seen = Instant::now();
        let mut tick = tokio::time::interval(heartbeat);
        tick.tick().await;

        loop {
            tokio::select! {
                _ = tick.tick() => {
                    if last_seen.elapsed() > idle_limit {
                        break;
                    }
                    if out_tx.try_send(Message::Ping(Vec::new().into())).is_err() {
                        break;
                    }
                }
                next = stream.next() => match next {
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Ping(_))) => {
                        last_seen = Instant::now();
                    }
                    Some(Ok(Message::Text(text))) => {
                        last_seen = Instant::now();
                        let Ok(frame) = serde_json::from_str::<Value>(&text) else { continue };
                        let Some(conn_id) = frame["connId"].as_str() else { continue };
                        match frame["op"].as_str().unwrap_or_default() {
                            "data" => {
                                let Some(payload) = frame["payload"].as_str() else { continue };
                                let client_tx = {
                                    let state = self.state.lock().await;
                                    state.hosts.get(&host_id)
                                        .filter(|h| h.session_id == session_id)
                                        .and_then(|h| h.clients.get(conn_id).cloned())
                                };
                                if let Some(tx) = client_tx {
                                    if tx.try_send(Message::Text(json!({"op": "data", "payload": payload}).to_string().into())).is_err() {
                                        let mut state = self.state.lock().await;
                                        if let Some(h) = state.hosts.get_mut(&host_id).filter(|h| h.session_id == session_id) {
                                            h.clients.remove(conn_id);
                                        }
                                        send_json(&out_tx, json!({"op": "client_close", "connId": conn_id}));
                                    }
                                }
                            }
                            "client_close" => {
                                let removed = {
                                    let mut state = self.state.lock().await;
                                    state.hosts.get_mut(&host_id)
                                        .filter(|h| h.session_id == session_id)
                                        .and_then(|h| h.clients.remove(conn_id))
                                };
                                if let Some(tx) = removed {
                                    send_json(&tx, json!({"op": "client_close"}));
                                }
                            }
                            _ => {}
                        }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {
                        last_seen = Instant::now();
                    }
                }
            }
        }

        let dropped_clients = {
            let mut state = self.state.lock().await;
            let matches = state
                .hosts
                .get(&host_id)
                .is_some_and(|h| h.session_id == session_id);
            if matches {
                state.hosts.remove(&host_id).map(|h| h.clients)
            } else {
                None
            }
        };
        if let Some(clients) = dropped_clients {
            for (_, tx) in clients {
                send_json(&tx, json!({"op": "host_offline"}));
            }
        }
    }

    async fn run_client(
        &self,
        host_id: String,
        out_tx: OutboundTx,
        mut stream: futures_util::stream::SplitStream<
            tokio_tungstenite::WebSocketStream<TcpStream>,
        >,
    ) {
        let conn_id = Uuid::new_v4().to_string();
        let host_tx = {
            let mut state = self.state.lock().await;
            let Some(host) = state.hosts.get_mut(&host_id) else {
                send_json(&out_tx, json!({"op": "error", "code": "host_offline"}));
                return;
            };
            host.clients.insert(conn_id.clone(), out_tx.clone());
            host.tx.clone()
        };
        if host_tx
            .try_send(Message::Text(
                json!({"op": "client_open", "connId": conn_id})
                    .to_string()
                    .into(),
            ))
            .is_err()
        {
            let mut state = self.state.lock().await;
            if let Some(h) = state.hosts.get_mut(&host_id) {
                h.clients.remove(&conn_id);
            }
            send_json(&out_tx, json!({"op": "error", "code": "host_offline"}));
            return;
        }
        send_json(
            &out_tx,
            json!({
                "op": "connected",
                "connId": conn_id,
                "maxFrameBytes": self.config.max_frame_bytes,
            }),
        );

        let heartbeat = self.config.heartbeat;
        let idle_limit = heartbeat.saturating_mul(3);
        let mut last_seen = Instant::now();
        let mut tick = tokio::time::interval(heartbeat);
        tick.tick().await;

        loop {
            tokio::select! {
                _ = tick.tick() => {
                    if last_seen.elapsed() > idle_limit {
                        break;
                    }
                    if out_tx.try_send(Message::Ping(Vec::new().into())).is_err() {
                        break;
                    }
                }
                next = stream.next() => match next {
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Ping(_))) => {
                        last_seen = Instant::now();
                    }
                    Some(Ok(Message::Text(text))) => {
                        last_seen = Instant::now();
                        let Ok(frame) = serde_json::from_str::<Value>(&text) else { continue };
                        if frame["op"].as_str() != Some("data") {
                            continue;
                        }
                        let Some(payload) = frame["payload"].as_str() else { continue };
                        if host_tx.try_send(Message::Text(
                            json!({"op": "data", "connId": conn_id, "payload": payload})
                                .to_string()
                                .into(),
                        )).is_err() {
                            send_json(&out_tx, json!({"op": "host_offline"}));
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {
                        last_seen = Instant::now();
                    }
                }
            }
        }

        let mut notify_host = None;
        {
            let mut state = self.state.lock().await;
            if let Some(host) = state.hosts.get_mut(&host_id) {
                if host.clients.remove(&conn_id).is_some() {
                    notify_host = Some(host.tx.clone());
                }
            }
        }
        if let Some(tx) = notify_host {
            send_json(&tx, json!({"op": "client_close", "connId": conn_id}));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::connect_async;

    async fn spawn_relay(secret: Option<&str>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let relay = Relay::new(Config {
            bind: addr,
            secret: secret.map(str::to_owned),
            max_frame_bytes: 1024 * 1024,
            heartbeat: Duration::from_secs(30),
        });
        tokio::spawn(async move {
            let _ = relay.serve(listener).await;
        });
        format!("ws://{addr}")
    }

    async fn recv_json(
        rx: &mut (impl StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin),
    ) -> Value {
        let msg = tokio::time::timeout(Duration::from_secs(5), rx.next())
            .await
            .expect("timed out")
            .expect("stream ended")
            .expect("ws error");
        serde_json::from_str(msg.to_text().unwrap()).unwrap()
    }

    #[tokio::test]
    async fn rejects_unauthorized_secret() {
        let url = spawn_relay(Some("top-secret")).await;
        let (mut ws, _) = connect_async(&url).await.unwrap();
        ws.send(Message::Text(
            json!({"op":"register_host","hostId":"h1","secret":"wrong"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let reply = recv_json(&mut ws).await;
        assert_eq!(reply["op"], "error");
        assert_eq!(reply["code"], "unauthorized");
    }

    #[tokio::test]
    async fn reports_host_offline() {
        let url = spawn_relay(Some("s")).await;
        let (mut ws, _) = connect_async(&url).await.unwrap();
        ws.send(Message::Text(
            json!({"op":"connect","hostId":"missing","secret":"s"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let reply = recv_json(&mut ws).await;
        assert_eq!(reply["op"], "error");
        assert_eq!(reply["code"], "host_offline");
    }

    #[tokio::test]
    async fn forwards_frames_and_notifies_disconnect() {
        let url = spawn_relay(Some("s")).await;
        let (mut host, _) = connect_async(&url).await.unwrap();
        host.send(Message::Text(
            json!({"op":"register_host","hostId":"h1","secret":"s"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let reg = recv_json(&mut host).await;
        assert_eq!(reg["op"], "registered");
        assert_eq!(reg["maxFrameBytes"], 1024 * 1024);

        let (mut client, _) = connect_async(&url).await.unwrap();
        client
            .send(Message::Text(
                json!({"op":"connect","hostId":"h1","secret":"s"})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        let opened = recv_json(&mut host).await;
        assert_eq!(opened["op"], "client_open");
        let conn_id = opened["connId"].as_str().unwrap().to_owned();
        let connected = recv_json(&mut client).await;
        assert_eq!(connected["op"], "connected");
        assert_eq!(connected["maxFrameBytes"], 1024 * 1024);

        client
            .send(Message::Text(
                json!({"op":"data","payload":"{\"hello\":1}"})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        let forwarded = recv_json(&mut host).await;
        assert_eq!(forwarded["op"], "data");
        assert_eq!(forwarded["connId"], conn_id);
        assert_eq!(forwarded["payload"], "{\"hello\":1}");

        host.send(Message::Text(
            json!({"op":"data","connId":conn_id,"payload":"{\"ack\":2}"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let reply = recv_json(&mut client).await;
        assert_eq!(reply["op"], "data");
        assert_eq!(reply["payload"], "{\"ack\":2}");

        drop(client);
        let closed = recv_json(&mut host).await;
        assert_eq!(closed["op"], "client_close");
        assert_eq!(closed["connId"], conn_id);
    }

    #[tokio::test]
    async fn notifies_clients_when_host_drops_and_isolates_hosts() {
        let url = spawn_relay(None).await;
        let (mut h1, _) = connect_async(&url).await.unwrap();
        let (mut h2, _) = connect_async(&url).await.unwrap();
        h1.send(Message::Text(
            json!({"op":"register_host","hostId":"h1"}).to_string().into(),
        ))
        .await
        .unwrap();
        h2.send(Message::Text(
            json!({"op":"register_host","hostId":"h2"}).to_string().into(),
        ))
        .await
        .unwrap();
        assert_eq!(recv_json(&mut h1).await["op"], "registered");
        assert_eq!(recv_json(&mut h2).await["op"], "registered");

        let (mut c1, _) = connect_async(&url).await.unwrap();
        c1.send(Message::Text(
            json!({"op":"connect","hostId":"h1"}).to_string().into(),
        ))
        .await
        .unwrap();
        let _ = recv_json(&mut h1).await;
        assert_eq!(recv_json(&mut c1).await["op"], "connected");

        let (mut c2, _) = connect_async(&url).await.unwrap();
        c2.send(Message::Text(
            json!({"op":"connect","hostId":"h2"}).to_string().into(),
        ))
        .await
        .unwrap();
        let h2_open = recv_json(&mut h2).await;
        let c2_id = h2_open["connId"].as_str().unwrap().to_owned();
        assert_eq!(recv_json(&mut c2).await["op"], "connected");

        drop(h1);
        assert_eq!(recv_json(&mut c1).await["op"], "host_offline");

        h2.send(Message::Text(
            json!({"op":"data","connId":c2_id,"payload":"still-alive"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let alive = recv_json(&mut c2).await;
        assert_eq!(alive["payload"], "still-alive");
    }
}
