//! Persistent outbound WebSocket tunnel to a self-hosted `pidesk-relay`.
//! Multiplexes virtual `connId` client sessions onto the same E2EE handler as LAN.
use super::{protocol, RemoteConnection, RemoteHost};
use anyhow::{bail, Context};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::ErrorKind,
    net::{TcpStream, ToSocketAddrs},
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};
use tungstenite::{
    client::IntoClientRequest, client_tls_with_config, stream::MaybeTlsStream, Connector, Message,
    WebSocket,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

const PING_INTERVAL: Duration = Duration::from_secs(25);
const IDLE_TIMEOUT: Duration = PING_INTERVAL.saturating_mul(3);

pub struct RelayClient {
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl RelayClient {
    pub fn start(
        host: Arc<RemoteHost>,
        relay_url: String,
        host_id: String,
        secret: String,
    ) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();
        let handle = thread::spawn(move || {
            let mut backoff = Duration::from_secs(1);
            while !stop_flag.load(SeqCst) {
                host.set_relay_state("connecting", None);
                let started = Instant::now();
                match run_once(
                    &host,
                    &relay_url,
                    &host_id,
                    &secret,
                    &stop_flag,
                    IDLE_TIMEOUT,
                ) {
                    Ok(()) => {
                        backoff = Duration::from_secs(1);
                    }
                    Err(err) => {
                        if stop_flag.load(SeqCst) {
                            break;
                        }
                        if started.elapsed() >= IDLE_TIMEOUT {
                            backoff = Duration::from_secs(1);
                        }
                        host.set_relay_state("error", Some(err.to_string()));
                    }
                }
                let deadline = Instant::now() + backoff;
                while !stop_flag.load(SeqCst) && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(100));
                }
                backoff = (backoff * 2).min(Duration::from_secs(30));
            }
        });
        Self {
            stop,
            handle: Some(handle),
        }
    }

    pub fn stop(&mut self) {
        self.stop.store(true, SeqCst);
        // Drop the handle without joining so saving settings or disabling remote
        // access returns immediately even when an old handshake is stalled.
        let _ = self.handle.take();
    }
}

impl Drop for RelayClient {
    fn drop(&mut self) {
        self.stop();
    }
}

// Intentionally pin rustls to the `ring` feature configured in Cargo.toml
// to avoid pulling in CMake/aws-lc-rs build dependencies.
#[allow(deprecated)]
fn build_tls_config() -> anyhow::Result<Arc<rustls::ClientConfig>> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let cfg = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .context("Failed to configure TLS protocol versions")?
    .with_root_certificates(roots)
    .with_no_client_auth();
    Ok(Arc::new(cfg))
}

fn connect_relay(relay_url: &str) -> anyhow::Result<WebSocket<MaybeTlsStream<TcpStream>>> {
    let req = relay_url
        .into_client_request()
        .context("Invalid relay URL")?;
    let uri = req.uri();
    let is_tls = match uri.scheme_str() {
        Some("wss") => true,
        Some("ws") => false,
        _ => bail!("Relay URL must start with ws:// or wss://"),
    };
    let raw_host = uri.host().context("Relay URL is missing host")?;
    let host = raw_host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(raw_host);
    let port = uri.port_u16().unwrap_or(if is_tls { 443 } else { 80 });

    let mut addrs = (host, port)
        .to_socket_addrs()
        .with_context(|| format!("Failed to resolve relay host {host}:{port}"))?;
    let mut last_err = None;
    let mut stream = None;
    for addr in addrs.by_ref() {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(s) => {
                stream = Some(s);
                break;
            }
            Err(err) => last_err = Some(err),
        }
    }
    let Some(stream) = stream else {
        let err = last_err
            .map(anyhow::Error::from)
            .unwrap_or_else(|| anyhow::anyhow!("No addresses resolved for {host}:{port}"));
        return Err(err.context(format!("Failed to connect to relay {host}:{port}")));
    };

    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = stream.set_write_timeout(Some(CONNECT_TIMEOUT));

    let connector = if is_tls {
        Connector::Rustls(build_tls_config()?)
    } else {
        Connector::Plain
    };
    let (mut ws, _) = client_tls_with_config(req, stream, None, Some(connector))
        .context("Relay WebSocket handshake failed")?;
    set_read_timeout(&mut ws);
    Ok(ws)
}

fn set_read_timeout(ws: &mut WebSocket<MaybeTlsStream<TcpStream>>) {
    let tcp = match ws.get_mut() {
        MaybeTlsStream::Plain(s) => s,
        MaybeTlsStream::Rustls(s) => s.get_mut(),
        _ => return,
    };
    let _ = tcp.set_nodelay(true);
    let _ = tcp.set_read_timeout(Some(Duration::from_millis(100)));
    let _ = tcp.set_write_timeout(Some(Duration::from_secs(10)));
}

fn run_once(
    host: &Arc<RemoteHost>,
    relay_url: &str,
    host_id: &str,
    secret: &str,
    stop: &AtomicBool,
    idle_timeout: Duration,
) -> anyhow::Result<()> {
    let mut ws = connect_relay(relay_url)?;
    if stop.load(SeqCst) {
        let _ = ws.close(None);
        return Ok(());
    }

    let mut register = json!({
        "op": "register_host",
        "hostId": host_id,
    });
    if !secret.is_empty() {
        register["secret"] = json!(secret);
    }
    ws.send(Message::Text(register.to_string().into()))?;

    let (relay_tx, relay_rx) = mpsc::sync_channel::<String>(512);
    let mut conns: HashMap<String, RemoteConnection> = HashMap::new();
    let mut registered = false;
    let mut max_frame_bytes = protocol::DEFAULT_RELAY_MAX_FRAME_BYTES;
    let mut last_ping = Instant::now();
    let mut last_received = last_ping;

    while !stop.load(SeqCst) {
        // A local proxy may keep accepting writes after its upstream has gone away.
        // The registration deadline is fixed even if the peer sends control frames.
        if !registered && last_received.elapsed() >= CONNECT_TIMEOUT {
            close_all(&mut conns);
            bail!("Relay registration timed out");
        }
        if registered && last_received.elapsed() >= idle_timeout {
            close_all(&mut conns);
            bail!("Relay heartbeat timed out");
        }
        for out in relay_rx.try_iter().take(512) {
            if ws.send(Message::Text(out.into())).is_err() {
                close_all(&mut conns);
                bail!("Relay send failed");
            }
        }
        if last_ping.elapsed() >= PING_INTERVAL {
            last_ping = Instant::now();
            if ws.send(Message::Ping(Vec::new().into())).is_err() {
                close_all(&mut conns);
                bail!("Relay ping failed");
            }
        }
        conns.retain(|conn_id, conn| {
            if conn.is_closed() {
                let _ = ws.send(Message::Text(
                    json!({"op": "client_close", "connId": conn_id})
                        .to_string()
                        .into(),
                ));
                false
            } else {
                true
            }
        });

        let incoming = ws.read();
        if registered && incoming.is_ok() {
            last_received = Instant::now();
        }
        match incoming {
            Ok(Message::Text(text)) => {
                let Ok(frame) = serde_json::from_str::<Value>(text.as_str()) else {
                    continue;
                };
                match frame["op"].as_str().unwrap_or_default() {
                    "registered" => {
                        registered = true;
                        if let Some(limit) = frame["maxFrameBytes"]
                            .as_u64()
                            .and_then(|n| usize::try_from(n).ok())
                            .filter(|&n| n >= 64 * 1024)
                        {
                            max_frame_bytes = limit;
                        }
                        last_received = Instant::now();
                        if !stop.load(SeqCst) {
                            host.set_relay_state("connected", None);
                        }
                    }
                    "error" => {
                        let code = frame["code"].as_str().unwrap_or("relay_error");
                        close_all(&mut conns);
                        bail!("Relay rejected host: {code}");
                    }
                    "client_open" => {
                        if let Some(conn_id) = frame["connId"].as_str() {
                            let (out_tx, out_rx) = mpsc::sync_channel::<String>(256);
                            let relay_tx_fwd = relay_tx.clone();
                            let cid = conn_id.to_owned();
                            thread::spawn(move || {
                                while let Ok(payload) = out_rx.recv() {
                                    let env = json!({
                                        "op": "data",
                                        "connId": cid,
                                        "payload": payload,
                                    });
                                    if relay_tx_fwd.try_send(env.to_string()).is_err() {
                                        break;
                                    }
                                }
                            });
                            let conn = host.new_connection_with_limit(
                                "relay",
                                out_tx,
                                Some(max_frame_bytes),
                            );
                            conns.insert(conn_id.to_owned(), conn);
                        }
                    }
                    "data" => {
                        if let (Some(conn_id), Some(payload)) =
                            (frame["connId"].as_str(), frame["payload"].as_str())
                        {
                            if let Some(conn) = conns.get_mut(conn_id) {
                                if !conn.on_frame(payload) {
                                    conn.close();
                                    conns.remove(conn_id);
                                    let _ = ws.send(Message::Text(
                                        json!({"op": "client_close", "connId": conn_id})
                                            .to_string()
                                            .into(),
                                    ));
                                }
                            }
                        }
                    }
                    "client_close" => {
                        if let Some(conn_id) = frame["connId"].as_str() {
                            if let Some(mut conn) = conns.remove(conn_id) {
                                conn.close();
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Message::Ping(data)) => {
                let _ = ws.send(Message::Pong(data));
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(err))
                if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(err) => {
                close_all(&mut conns);
                return Err(err.into());
            }
        }
    }
    let _ = ws.close(None);
    close_all(&mut conns);
    if !registered && !stop.load(SeqCst) {
        bail!("Relay disconnected before registration");
    }
    Ok(())
}

fn close_all(conns: &mut HashMap<String, RemoteConnection>) {
    for (_, mut conn) in conns.drain() {
        conn.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn tls_connector_builds_without_panicking() {
        let cfg = build_tls_config();
        assert!(cfg.is_ok());
    }

    #[test]
    fn wss_connect_fails_cleanly_on_closed_port_without_panicking() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let res = connect_relay(&format!("wss://127.0.0.1:{port}/ws"));
        assert!(res.is_err());
    }

    #[test]
    fn silent_tunnel_returns_to_reconnect_loop_even_if_tcp_stays_open() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(4)))
                .unwrap();
            let mut ws = tungstenite::accept(stream).unwrap();
            assert!(ws.read().unwrap().is_text());
            ws.send(Message::Text(
                json!({"op": "registered"}).to_string().into(),
            ))
            .unwrap();
            // Remain connected but send nothing after registration.
            let _ = ws.read();
        });
        let dir = tempfile::tempdir().unwrap();
        let host = RemoteHost::load(dir.path().to_path_buf(), Default::default()).unwrap();
        let result = run_once(
            &host,
            &url,
            "test",
            "",
            &AtomicBool::new(false),
            Duration::from_millis(250),
        );
        server.join().unwrap();
        assert_eq!(result.unwrap_err().to_string(), "Relay heartbeat timed out");
    }

    #[test]
    fn stop_returns_immediately_even_when_peer_stalls_handshake() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let _server = thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                thread::sleep(Duration::from_secs(3));
                drop(stream);
            }
        });
        let tmp = tempfile::tempdir().unwrap();
        let events = crate::service::Events::default();
        let host = RemoteHost::load(tmp.path().to_path_buf(), events).unwrap();
        let mut client = RelayClient::start(
            host,
            format!("wss://127.0.0.1:{port}/ws"),
            "host-test".to_owned(),
            String::new(),
        );
        thread::sleep(Duration::from_millis(150));
        let started = Instant::now();
        client.stop();
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "stop() blocked for {:?}",
            started.elapsed()
        );
    }
}
