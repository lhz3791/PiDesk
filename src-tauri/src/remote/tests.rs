use super::*;
use std::{
    cell::RefCell,
    net::TcpListener,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

fn pair_and_ping(
    host_id: &str,
    host_pub: &str,
    pair_code: &[u8],
    device_id: &str,
    host: &Arc<RemoteHost>,
    mut send_fn: impl FnMut(String),
    mut recv_fn: impl FnMut() -> String,
) {
    let (dev_secret, dev_pub) = crypto::generate_keypair();
    let nonce = crypto::random_b64u::<16>();
    let proof = crypto::pair_proof(pair_code, "pair-req", host_id, device_id, &dev_pub, &nonce);
    send_fn(
        json!({
            "type": "pair_req",
            "v": 1,
            "deviceId": device_id,
            "deviceName": "Pixel Test",
            "devicePub": dev_pub,
            "nonce": nonce,
            "proof": proof,
        })
        .to_string(),
    );
    let ack: Value = serde_json::from_str(&recv_fn()).unwrap();
    assert_eq!(ack["ok"], true);
    assert_eq!(
        ack["proof"],
        crypto::pair_ack_proof(pair_code, host_id, device_id, &nonce)
    );

    // Exercise legacy clients on LAN and address recovery through the relay.
    let want_lan = device_id == "test-phone-relay";
    let (mut client, info) = protocol::test_client_handshake(
        host_id,
        device_id,
        host_pub,
        &dev_secret,
        want_lan,
        &mut send_fn,
        &mut recv_fn,
    )
    .unwrap();

    assert_eq!(info, want_lan.then(|| json!({"lan": host.status()["lan"]})));

    // The same authenticated socket must survive changes to the close policy.
    let port = host.status()["lanPort"].clone();
    for keep in [false, true] {
        let status = host
            .configure(&json!({"keepAliveInBackground": keep}))
            .unwrap();
        assert_eq!(host.keep_alive_in_background(), keep);
        assert_eq!(status["lanPort"], port);
    }

    let ping = client
        .encrypt_json(&json!({"kind": "ping", "ts": 123}))
        .unwrap();
    send_fn(ping);
    let pong = client.decrypt_json(&recv_fn()).unwrap();
    assert_eq!(pong["kind"], "pong");
    assert_eq!(pong["ts"], 123);
}

#[test]
fn remote_pairing_handshake_and_ping_over_lan() {
    let dir = tempfile::tempdir().unwrap();
    let host = RemoteHost::load(dir.path().to_path_buf(), Events::default()).unwrap();
    let cfg = host
        .configure(&json!({"enabled": true, "lanPort": 0, "keepAliveInBackground": true}))
        .unwrap();
    assert_eq!(cfg["enabled"], true);
    assert_eq!(cfg["lanRunning"], true);

    let lan_port = cfg["lanPort"].as_u64().unwrap() as u16;
    let host_id = cfg["hostId"].as_str().unwrap().to_owned();
    let pair_info = host.create_pairing().unwrap();
    let raw_b64 = pair_info["uri"]
        .as_str()
        .unwrap()
        .strip_prefix("pidesk://pair?d=")
        .unwrap();
    let payload: Value = serde_json::from_slice(&crypto::b64u_decode(raw_b64).unwrap()).unwrap();
    assert_eq!(payload["l"], cfg["lan"]);
    let pair_code = crypto::b64u_decode(payload["c"].as_str().unwrap()).unwrap();
    let host_pub = payload["p"].as_str().unwrap().to_owned();

    let (ws, _) = tungstenite::connect(format!("ws://127.0.0.1:{lan_port}")).unwrap();
    let ws = RefCell::new(ws);
    pair_and_ping(
        &host_id,
        &host_pub,
        &pair_code,
        "test-phone-lan",
        &host,
        |raw| {
            ws.borrow_mut()
                .send(tungstenite::Message::Text(raw.into()))
                .unwrap();
        },
        || ws.borrow_mut().read().unwrap().to_text().unwrap().to_owned(),
    );

    host.revoke_device("test-phone-lan").unwrap();
    host.shutdown();
}

#[test]
fn remote_pairing_handshake_and_ping_over_relay() {
    let relay_bin = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("relay/target/release")
        .join(format!("pidesk-relay{}", std::env::consts::EXE_SUFFIX));
    if !relay_bin.is_file() {
        return;
    }
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let secret = "test-relay-secret";
    let mut child = Command::new(&relay_bin)
        .env("PIDESK_RELAY_BIND", format!("127.0.0.1:{port}"))
        .env("PIDESK_RELAY_SECRET", secret)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn pidesk-relay");
    let relay_url = format!("ws://127.0.0.1:{port}");
    let addr: std::net::SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    let ready = Instant::now() + Duration::from_secs(2);
    while Instant::now() < ready {
        if std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }

    let dir = tempfile::tempdir().unwrap();
    let host = RemoteHost::load(dir.path().to_path_buf(), Events::default()).unwrap();
    let cfg = host
        .configure(&json!({
            "enabled": true,
            "lanPort": 0,
            "relayUrl": relay_url,
            "relaySecret": secret,
        }))
        .unwrap();
    let host_id = cfg["hostId"].as_str().unwrap().to_owned();

    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline && host.status()["relayState"] != "connected" {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(host.status()["relayState"], "connected");

    let pair_info = host.create_pairing().unwrap();
    let raw_b64 = pair_info["uri"]
        .as_str()
        .unwrap()
        .strip_prefix("pidesk://pair?d=")
        .unwrap();
    let payload: Value = serde_json::from_slice(&crypto::b64u_decode(raw_b64).unwrap()).unwrap();
    assert_eq!(payload["l"], cfg["lan"]);
    let pair_code = crypto::b64u_decode(payload["c"].as_str().unwrap()).unwrap();
    let host_pub = payload["p"].as_str().unwrap().to_owned();

    let (mut ws, _) = tungstenite::connect(&relay_url).unwrap();
    ws.send(tungstenite::Message::Text(
        json!({"op": "connect", "hostId": host_id, "secret": secret})
            .to_string()
            .into(),
    ))
    .unwrap();
    let connected: Value = serde_json::from_str(ws.read().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(connected["op"], "connected");

    let ws = RefCell::new(ws);
    pair_and_ping(
        &host_id,
        &host_pub,
        &pair_code,
        "test-phone-relay",
        &host,
        |raw| {
            ws.borrow_mut()
                .send(tungstenite::Message::Text(
                    json!({"op": "data", "payload": raw}).to_string().into(),
                ))
                .unwrap();
        },
        || {
            let env: Value =
                serde_json::from_str(ws.borrow_mut().read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(env["op"], "data");
            env["payload"].as_str().unwrap().to_owned()
        },
    );

    host.shutdown();
    let _ = child.kill();
    let _ = child.wait();
}

/// Real cross-kernel verification against installed `pi`, `opencode`, and `codex`.
/// Run with: `cargo test --locked --manifest-path src-tauri/Cargo.toml -- remote::tests::cross_kernel_live_service --ignored --nocapture`
#[test]
#[ignore]
fn cross_kernel_live_service() {
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let script = repo_root.join("dist/tauri/tools/config.cjs");
    assert!(script.is_file(), "Run npm run tauri:assets first");

    let profile = tempfile::tempdir().unwrap();
    let ws_dir = tempfile::tempdir().unwrap();
    let ws_path = ws_dir.path().to_str().unwrap().to_owned();
    fs::write(ws_dir.path().join("hello.txt"), "remote check\n").unwrap();

    let service = Service::start(script, profile.path().to_path_buf(), None).unwrap();
    let _ = service.call("pi:workspace-add", &json!([ws_path]));
    let boot = service
        .call_remote("conn-1", "pi:get-bootstrap", &json!([]), None)
        .unwrap();
    assert!(boot.get("runtime").is_none(), "runtime path must be stripped");

    let harnesses = service
        .call_remote("conn-1", "pi:list-harnesses", &json!([]), None)
        .unwrap();
    println!("HARNESSES: {harnesses}");

    // Blocked desktop/admin operations must be rejected.
    for blocked in [
        "pi:browse-workspace",
        "pi:open-path",
        "pi:delete-sessions",
        "pi:remote-configure",
        "pi:kernel-install",
        "pi:mcp-save",
        "pi:skills-delete",
        "pi:model-provider-save",
    ] {
        let res = service.call_remote("conn-1", blocked, &json!([]), None);
        assert!(res.is_err(), "{blocked} should be rejected");
    }

    // Remote retain-sessions must stay isolated from desktop pinned keys.
    service
        .call_remote("conn-1", "pi:retain-sessions", &json!([["r-1"]]), None)
        .unwrap();
    assert!(service.agents.book.lock().unwrap().pinned.is_empty());
    assert!(service
        .agents
        .book
        .lock()
        .unwrap()
        .remote_pinned
        .get("conn-1")
        .is_some_and(|s| s.contains("r-1")));
    service.on_remote_disconnect("conn-1");
    assert!(!service
        .agents
        .book
        .lock()
        .unwrap()
        .remote_pinned
        .contains_key("conn-1"));

    // File listing over remote RPC works.
    let files = service
        .call_remote("conn-1", "pi:files-list", &json!([ws_path]), None)
        .unwrap();
    assert!(files.to_string().contains("hello.txt"));

    // Verify opening a fresh background session on each supported kernel.
    for kernel in ["pi", "opencode", "codex"] {
        let opened = service.call_remote(
            "conn-1",
            "remote:new-session",
            &json!([ws_path, kernel]),
            None,
        );
        match opened {
            Ok(info) => {
                let status = info["status"].as_str().unwrap_or("unknown");
                let key = info["sessionKey"].as_str().unwrap_or_default().to_owned();
                println!("KERNEL {kernel}: status={status} key={key}");
                if status == "ready" && !key.is_empty() {
                    // A phone can spend longer than the idle grace composing its first prompt.
                    let agent = service.agents.resolve_target(Some(&key)).unwrap();
                    for retained in [json!([[]]), json!([[key]])] {
                        service
                            .call_remote("conn-1", "pi:retain-sessions", &retained, Some(&key))
                            .unwrap();
                        *agent.touched.lock().unwrap() = Instant::now() - Duration::from_secs(180);
                        service.agents.reap();
                        assert!(service.agents.pinned(&agent), "{kernel}");
                        service
                            .call_remote("conn-1", "pi:get-state", &json!([]), Some(&key))
                            .unwrap();
                    }
                    let download = service
                        .call_remote(
                            "conn-1",
                            "remote:download-chunk",
                            &json!([ws_dir.path().join("hello.txt"), 0]),
                            Some(&key),
                        )
                        .unwrap();
                    assert_eq!(download["data"], "cmVtb3RlIGNoZWNrCg==", "{kernel}");
                    let models = service.call_remote("conn-1", "pi:get-models", &json!([]), Some(&key));
                    let thinking =
                        service.call_remote("conn-1", "pi:get-thinking-levels", &json!([]), Some(&key));
                    let model_count = models
                        .ok()
                        .and_then(|v| v.as_array().map(|a| a.len()))
                        .unwrap_or(0);
                    let thinking_ok = thinking.is_ok();
                    println!("KERNEL {kernel}: models={model_count} thinking_ok={thinking_ok}");
                    let _ = service.call_remote("conn-1", "remote:release-session", &json!([key]), None);
                } else {
                    println!("KERNEL {kernel}: detail={}", info["message"]);
                }
            }
            Err(err) => println!("KERNEL {kernel}: error={err:#}"),
        }
    }

    // Confirm desktop remote RPCs enforce allowlist on `pi:prompt` target resolution.
    let bad_target = service.call_remote(
        "conn-1",
        "pi:prompt",
        &json!([{"message": "hi"}]),
        Some("nonexistent-key"),
    );
    assert!(bad_target.is_err());

    service.shutdown();
}
