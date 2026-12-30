//! Desktop remote access host: manages pairing, authorized devices, LAN WS
//! listener, self-hosted relay tunnel, and E2EE RPC forwarding to `Service`.
mod connection;
mod crypto;
mod lan;
mod protocol;
mod qr;
mod relay_client;
#[cfg(unix)]
mod unix_lan;
#[cfg(windows)]
mod windows_lan;

pub use connection::RemoteConnection;

use crate::service::{Events, Service};
use anyhow::{ensure, Context, Result};
use lan::lan_addresses;
use p256::SecretKey;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc, Arc, Mutex, Weak,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const CONFIG_FILE: &str = "remote-access.json";
const DEFAULT_LAN_PORT: u16 = 39450;
const PAIR_TTL_SECS: u64 = 120;
const MAX_AUTH_FAILURES: u32 = 5;
const LOCKOUT_SECS: u64 = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub device_id: String,
    pub device_name: String,
    pub device_pub: String,
    pub paired_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedConfig {
    host_id: String,
    host_name: String,
    host_priv_key: String,
    host_pub_key: String,
    enabled: bool,
    lan_port: u16,
    relay_url: String,
    relay_secret: String,
    keep_alive_in_background: bool,
    devices: Vec<PairedDevice>,
}

struct PairingState {
    code: Vec<u8>,
    uri: String,
    svg: String,
    expires_at: Instant,
    expires_at_ms: u64,
    failures: u32,
}

struct ActiveConn {
    device_id: String,
    device_name: String,
    transport: String,
    connected_at: u64,
    close_flag: Arc<AtomicBool>,
}

struct Runtime {
    lan: Option<lan::LanServer>,
    relay: Option<relay_client::RelayClient>,
    relay_state: String,
    relay_error: Option<String>,
    pairing: Option<PairingState>,
    active: HashMap<String, ActiveConn>,
    auth_failures: u32,
    locked_until: Option<Instant>,
}

pub struct RemoteHost {
    path: PathBuf,
    events: Events,
    service: Mutex<Weak<Service>>,
    config: Mutex<PersistedConfig>,
    host_secret: Mutex<SecretKey>,
    runtime: Mutex<Runtime>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn default_host_name() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            fs::read_to_string("/etc/hostname")
                .ok()
                .map(|s| s.trim().to_owned())
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "PiDesk Desktop".to_owned())
}

fn default_config() -> (PersistedConfig, SecretKey) {
    let (secret, pub_b64) = crypto::generate_keypair();
    let cfg = PersistedConfig {
        host_id: Uuid::new_v4().to_string(),
        host_name: default_host_name(),
        host_priv_key: crypto::encode_secret_key(&secret),
        host_pub_key: pub_b64,
        enabled: false,
        lan_port: DEFAULT_LAN_PORT,
        relay_url: String::new(),
        relay_secret: String::new(),
        keep_alive_in_background: true,
        devices: Vec::new(),
    };
    (cfg, secret)
}

fn save_config(path: &PathBuf, cfg: &PersistedConfig) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(cfg)?;
    crate::settings::write_atomic(path, &bytes, Some(0o600))
}

impl RemoteHost {
    pub fn load(profile: PathBuf, events: Events) -> Result<Arc<Self>> {
        let path = profile.join(CONFIG_FILE);
        let (cfg, secret) = match fs::read(&path) {
            Ok(bytes) => {
                let parsed: PersistedConfig =
                    serde_json::from_slice(&bytes).context("Invalid remote-access.json")?;
                let secret = crypto::decode_secret_key(&parsed.host_priv_key)?;
                (parsed, secret)
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => default_config(),
            Err(err) => return Err(err.into()),
        };
        Ok(Arc::new(Self {
            path,
            events,
            service: Mutex::new(Weak::new()),
            config: Mutex::new(cfg),
            host_secret: Mutex::new(secret),
            runtime: Mutex::new(Runtime {
                lan: None,
                relay: None,
                relay_state: "offline".to_owned(),
                relay_error: None,
                pairing: None,
                active: HashMap::new(),
                auth_failures: 0,
                locked_until: None,
            }),
        }))
    }

    pub fn attach_and_start(self: &Arc<Self>, service: &Arc<Service>) {
        *self.service.lock().unwrap() = Arc::downgrade(service);
        let enabled = self.config.lock().unwrap().enabled;
        if enabled {
            let _ = self.apply_transport();
        }
    }

    pub fn keep_alive_in_background(&self) -> bool {
        let cfg = self.config.lock().unwrap();
        cfg.enabled && cfg.keep_alive_in_background
    }

    pub fn set_relay_state(&self, state: &str, error: Option<String>) {
        {
            let mut rt = self.runtime.lock().unwrap();
            rt.relay_state = state.to_owned();
            rt.relay_error = error;
        }
        self.emit_status();
    }

    fn emit_status(&self) {
        self.events.emit("pi:remote-changed", self.status());
    }

    pub fn status(&self) -> Value {
        let cfg = self.config.lock().unwrap();
        let mut rt = self.runtime.lock().unwrap();
        if rt
            .pairing
            .as_ref()
            .is_some_and(|p| Instant::now() >= p.expires_at)
        {
            rt.pairing = None;
        }
        let lan_port = rt.lan.as_ref().map(|s| s.port).unwrap_or(cfg.lan_port);
        let lan_urls = lan_addresses(lan_port);
        let active: Vec<Value> = rt
            .active
            .iter()
            .map(|(conn_id, conn)| {
                json!({
                    "connId": conn_id,
                    "deviceId": conn.device_id,
                    "deviceName": conn.device_name,
                    "transport": conn.transport,
                    "connectedAt": conn.connected_at,
                })
            })
            .collect();
        let pairing = rt.pairing.as_ref().map(|p| {
            json!({
                "uri": p.uri,
                "svg": p.svg,
                "expiresAt": p.expires_at_ms,
                "lan": lan_urls,
            })
        });
        json!({
            "enabled": cfg.enabled,
            "hostId": cfg.host_id,
            "hostName": cfg.host_name,
            "lanPort": lan_port,
            "lanRunning": rt.lan.is_some(),
            "lan": lan_urls,
            "relayUrl": cfg.relay_url,
            "hasRelaySecret": !cfg.relay_secret.is_empty(),
            "relayState": rt.relay_state,
            "relayError": rt.relay_error,
            "keepAliveInBackground": cfg.keep_alive_in_background,
            "devices": cfg.devices,
            "activeConnections": active,
            "pairing": pairing,
        })
    }

    pub fn configure(self: &Arc<Self>, patch: &Value) -> Result<Value> {
        let restart = {
            let mut current = self.config.lock().unwrap();
            let mut cfg = current.clone();
            if let Some(v) = patch["enabled"].as_bool() {
                cfg.enabled = v;
            }
            if let Some(name) = patch["hostName"].as_str() {
                let trimmed = name.trim();
                ensure!(
                    !trimmed.is_empty() && trimmed.chars().count() <= 80,
                    "Invalid host name"
                );
                cfg.host_name = trimmed.to_owned();
            }
            if let Some(port) = patch["lanPort"].as_u64() {
                ensure!((1024..=65535).contains(&port) || port == 0, "Invalid port");
                cfg.lan_port = port as u16;
            }
            if let Some(url) = patch["relayUrl"].as_str() {
                let trimmed = url.trim();
                ensure!(
                    trimmed.is_empty()
                        || trimmed.starts_with("ws://")
                        || trimmed.starts_with("wss://"),
                    "Relay URL must start with ws:// or wss://"
                );
                cfg.relay_url = trimmed.to_owned();
            }
            if let Some(secret) = patch["relaySecret"].as_str() {
                cfg.relay_secret = secret.trim().to_owned();
            }
            if let Some(keep) = patch["keepAliveInBackground"].as_bool() {
                cfg.keep_alive_in_background = keep;
            }
            save_config(&self.path, &cfg)?;
            // Changing the close policy or display name must not disconnect phones.
            let restart = cfg.enabled != current.enabled
                || cfg.lan_port != current.lan_port
                || cfg.relay_url != current.relay_url
                || cfg.relay_secret != current.relay_secret
                || (cfg.enabled && self.runtime.lock().unwrap().lan.is_none());
            *current = cfg;
            restart
        };
        if restart {
            self.apply_transport()?;
        }
        let snapshot = self.status();
        self.emit_status();
        Ok(snapshot)
    }

    fn apply_transport(self: &Arc<Self>) -> Result<()> {
        let (enabled, lan_port, relay_url, relay_secret, host_id) = {
            let cfg = self.config.lock().unwrap();
            (
                cfg.enabled,
                cfg.lan_port,
                cfg.relay_url.clone(),
                cfg.relay_secret.clone(),
                cfg.host_id.clone(),
            )
        };
        let (old_lan, old_relay, old_conns) = {
            let mut rt = self.runtime.lock().unwrap();
            let old_lan = rt.lan.take();
            let old_relay = rt.relay.take();
            let old_conns = if enabled {
                Vec::new()
            } else {
                rt.pairing = None;
                rt.relay_state = "offline".to_owned();
                rt.relay_error = None;
                rt.active.drain().map(|(_, c)| c.close_flag).collect()
            };
            (old_lan, old_relay, old_conns)
        };
        drop(old_lan);
        drop(old_relay);
        for flag in old_conns {
            flag.store(true, SeqCst);
        }
        if !enabled {
            return Ok(());
        }
        let lan = lan::LanServer::start(self.clone(), lan_port)?;
        let relay = (!relay_url.is_empty()).then(|| {
            relay_client::RelayClient::start(self.clone(), relay_url, host_id, relay_secret)
        });
        let mut rt = self.runtime.lock().unwrap();
        rt.lan = Some(lan);
        rt.relay = relay;
        if rt.relay.is_none() {
            rt.relay_state = "offline".to_owned();
            rt.relay_error = None;
        }
        Ok(())
    }

    pub fn create_pairing(&self) -> Result<Value> {
        let (host_id, host_name, host_pub, lan_port, relay_url, relay_secret) = {
            let cfg = self.config.lock().unwrap();
            ensure!(cfg.enabled, "Enable remote access first");
            (
                cfg.host_id.clone(),
                cfg.host_name.clone(),
                cfg.host_pub_key.clone(),
                cfg.lan_port,
                cfg.relay_url.clone(),
                cfg.relay_secret.clone(),
            )
        };
        let actual_port = self
            .runtime
            .lock()
            .unwrap()
            .lan
            .as_ref()
            .map(|s| s.port)
            .unwrap_or(lan_port);
        let code = crypto::random_bytes::<32>().to_vec();
        let code_b64 = crypto::b64u_encode(&code);
        let lan = lan_addresses(actual_port);
        // Use compact short keys to keep QR version low for reliable camera scanning.
        // Android's PairingPayload.parse accepts both compact and legacy long keys.
        let mut payload = json!({
            "v": protocol::PROTOCOL_VERSION,
            "i": host_id,
            "n": host_name,
            "p": host_pub,
            "l": lan,
            "c": code_b64,
        });
        if !relay_url.is_empty() {
            payload["r"] = json!(relay_url);
        }
        if !relay_secret.is_empty() {
            payload["s"] = json!(relay_secret);
        }
        let uri = qr::build_pair_uri(&payload)?;
        let svg = qr::render_svg(&uri)?;
        let expires_at_ms = now_ms() + PAIR_TTL_SECS * 1000;
        let info = json!({
            "uri": uri,
            "svg": svg,
            "expiresAt": expires_at_ms,
            "lan": lan,
        });
        self.runtime.lock().unwrap().pairing = Some(PairingState {
            code,
            uri,
            svg,
            expires_at: Instant::now() + Duration::from_secs(PAIR_TTL_SECS),
            expires_at_ms,
            failures: 0,
        });
        self.emit_status();
        Ok(info)
    }

    pub fn cancel_pairing(&self) -> Value {
        self.runtime.lock().unwrap().pairing = None;
        let snapshot = self.status();
        self.emit_status();
        snapshot
    }

    pub fn revoke_device(&self, device_id: &str) -> Result<Value> {
        let flags: Vec<Arc<AtomicBool>>;
        {
            let mut cfg = self.config.lock().unwrap();
            cfg.devices.retain(|d| d.device_id != device_id);
            save_config(&self.path, &cfg)?;
        }
        {
            let rt = self.runtime.lock().unwrap();
            flags = rt
                .active
                .values()
                .filter(|c| c.device_id == device_id)
                .map(|c| c.close_flag.clone())
                .collect();
        }
        for flag in flags {
            flag.store(true, SeqCst);
        }
        let snapshot = self.status();
        self.emit_status();
        Ok(snapshot)
    }

    pub fn shutdown(&self) {
        let (lan, relay, flags) = {
            let mut rt = self.runtime.lock().unwrap();
            (
                rt.lan.take(),
                rt.relay.take(),
                rt.active
                    .drain()
                    .map(|(_, c)| c.close_flag)
                    .collect::<Vec<_>>(),
            )
        };
        for flag in flags {
            flag.store(true, SeqCst);
        }
        drop(lan);
        drop(relay);
    }

    pub(crate) fn new_connection(
        self: &Arc<Self>,
        transport: &str,
        out_tx: mpsc::SyncSender<String>,
    ) -> RemoteConnection {
        let max_frame_bytes = (transport == "relay").then_some(protocol::DEFAULT_RELAY_MAX_FRAME_BYTES);
        RemoteConnection::new(self.clone(), transport, out_tx, max_frame_bytes)
    }

    pub(crate) fn new_connection_with_limit(
        self: &Arc<Self>,
        transport: &str,
        out_tx: mpsc::SyncSender<String>,
        max_frame_bytes: Option<usize>,
    ) -> RemoteConnection {
        RemoteConnection::new(self.clone(), transport, out_tx, max_frame_bytes)
    }

    fn record_auth_failure(&self) {
        let mut rt = self.runtime.lock().unwrap();
        rt.auth_failures += 1;
        if rt.auth_failures >= MAX_AUTH_FAILURES {
            rt.locked_until = Some(Instant::now() + Duration::from_secs(LOCKOUT_SECS));
            rt.auth_failures = 0;
        }
    }

    fn is_locked_out(&self) -> bool {
        let mut rt = self.runtime.lock().unwrap();
        if let Some(until) = rt.locked_until {
            if Instant::now() < until {
                return true;
            }
            rt.locked_until = None;
        }
        false
    }
}

#[cfg(test)]
mod tests;
