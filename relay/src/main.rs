mod server;

use server::{Config, Relay};
use std::net::SocketAddr;
use std::time::Duration;
use tokio::net::TcpListener;

fn parse_env_usize(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(default)
}

fn load_config() -> Config {
    let bind: SocketAddr = std::env::var("PIDESK_RELAY_BIND")
        .unwrap_or_else(|_| "0.0.0.0:8787".to_owned())
        .parse()
        .expect("PIDESK_RELAY_BIND must be a valid socket address");
    let secret = std::env::var("PIDESK_RELAY_SECRET")
        .ok()
        .filter(|s| !s.is_empty());
    let max_frame_bytes = parse_env_usize("PIDESK_RELAY_MAX_FRAME_MB", 16) * 1024 * 1024;
    let heartbeat = Duration::from_secs(parse_env_usize("PIDESK_RELAY_HEARTBEAT_SECS", 30) as u64);
    Config {
        bind,
        secret,
        max_frame_bytes,
        heartbeat,
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = load_config();
    let listener = TcpListener::bind(config.bind).await?;
    let auth_mode = if config.secret.is_some() {
        "secret-protected"
    } else {
        "open (set PIDESK_RELAY_SECRET for production)"
    };
    println!(
        "pidesk-relay listening on {} ({auth_mode}, max frame {} MB)",
        listener.local_addr()?,
        config.max_frame_bytes / (1024 * 1024)
    );
    let relay = Relay::new(config);
    tokio::select! {
        res = relay.serve(listener) => res?,
        _ = tokio::signal::ctrl_c() => {
            println!("pidesk-relay shutting down");
        }
    }
    Ok(())
}
