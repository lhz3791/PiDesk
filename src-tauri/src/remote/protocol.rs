//! Remote Protocol v1 wire framing: pairing, mutual-auth E2EE handshake,
//! and encrypted RPC/event envelope encoding.
use super::crypto::{
    b64u_decode, b64u_encode, confirm_tag, ct_eq, decode_public_key, derive_session_keys,
    ecdh_shared, generate_keypair, pair_ack_proof, pair_proof, random_bytes, DirectionalCipher,
};
use anyhow::{bail, ensure, Context, Result};
use p256::SecretKey;
use serde_json::{json, Value};

pub const PROTOCOL_VERSION: u64 = 1;

pub const DEFAULT_RELAY_MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const RELAY_ENVELOPE_OVERHEAD: usize = 1024;

// Allow for base64 expansion, the AEAD tag, and both JSON envelopes before
// allocating a sequence number on the shared relay tunnel.
pub fn relay_plain_limit(max_frame_bytes: usize) -> usize {
    max_frame_bytes.saturating_sub(RELAY_ENVELOPE_OVERHEAD) / 4 * 3
}

pub struct EstablishedSession {
    pub device_id: String,
    pub device_name: String,
    pub recv: DirectionalCipher,
    pub send: DirectionalCipher,
}

impl EstablishedSession {
    pub fn encrypt_json(&mut self, value: &Value) -> Result<String> {
        self.encrypt_bytes(&serde_json::to_vec(value)?)
    }

    pub fn encrypt_reply(
        &mut self,
        reply: &Value,
        max_plain_bytes: Option<usize>,
    ) -> Result<String> {
        let bytes = serde_json::to_vec(reply)?;
        if max_plain_bytes.is_some_and(|limit| bytes.len() > limit) {
            // Reject just this RPC. Sending the large frame would disconnect every
            // phone sharing the host's tunnel, including on subsequent retries.
            return self.encrypt_json(&json!({
                "kind": "reply", "id": reply["id"], "error": "Response too large for relay"
            }));
        }
        self.encrypt_bytes(&bytes)
    }

    pub fn encrypt_event(
        &mut self,
        event: &Value,
        max_plain_bytes: Option<usize>,
    ) -> Result<Option<String>> {
        let bytes = serde_json::to_vec(event)?;
        if max_plain_bytes.is_some_and(|limit| bytes.len() > limit) {
            // Drop an oversized push before encrypting so the sequence counter
            // stays in sync and the shared relay tunnel remains alive.
            return Ok(None);
        }
        self.encrypt_bytes(&bytes).map(Some)
    }

    fn encrypt_bytes(&mut self, bytes: &[u8]) -> Result<String> {
        let (seq, ct) = self.send.encrypt(bytes)?;
        Ok(json!({"type": "enc", "seq": seq, "ct": ct}).to_string())
    }

    pub fn decrypt_json(&mut self, raw: &str) -> Result<Value> {
        let frame: Value = serde_json::from_str(raw).context("Invalid encrypted envelope")?;
        ensure!(frame["type"] == "enc", "Expected encrypted frame");
        let seq = frame["seq"].as_u64().context("Missing frame sequence")?;
        let ct = frame["ct"].as_str().context("Missing ciphertext")?;
        let pt = self.recv.decrypt(seq, ct)?;
        serde_json::from_slice(&pt).context("Invalid decrypted JSON")
    }
}

#[test]
fn oversized_relay_frames_preserve_sequence_numbers_on_same_connection() -> Result<()> {
    let key = random_bytes::<32>();
    let mut session = EstablishedSession {
        device_id: "phone".into(),
        device_name: "test".into(),
        recv: DirectionalCipher::new(&key),
        send: DirectionalCipher::new(&key),
    };
    let limit = Some(relay_plain_limit(4 * 1024));
    let huge_reply = json!({"kind":"reply","id":"open","data":"x".repeat(4 * 1024)});
    let raw = session.encrypt_reply(&huge_reply, limit)?;
    assert!(raw.len() < 512);
    let error = session.decrypt_json(&raw)?;
    assert_eq!(error["id"], "open");
    assert!(error["error"].is_string());

    let huge_event = json!({"kind":"event","channel":"pi:event","payload":"x".repeat(4 * 1024)});
    assert!(session.encrypt_event(&huge_event, limit)?.is_none());

    let next = json!({"kind":"reply","id":"next","data":{"status":"ready"}});
    let raw = session.encrypt_reply(&next, limit)?;
    assert_eq!(session.decrypt_json(&raw)?, next);
    Ok(())
}

pub enum HandshakeStep {
    /// Pair request processed; caller should send `reply` and wait for `hello`.
    Paired {
        device_id: String,
        device_name: String,
        device_pub: String,
        reply: String,
    },
    /// Hello accepted; caller should send `reply` and wait for `client_auth`.
    HelloAck {
        pending: PendingHostAuth,
        reply: String,
    },
    /// Auth failed; send `reply` and close.
    Reject { reply: String },
}

pub struct PendingHostAuth {
    device_id: String,
    device_name: String,
    c2h_key: [u8; 32],
    h2c_key: [u8; 32],
    transcript_hash: String,
}

impl PendingHostAuth {
    pub fn finish(
        self,
        raw: &str,
        lan: impl FnOnce() -> Vec<String>,
    ) -> Result<(EstablishedSession, String)> {
        let msg: Value = serde_json::from_str(raw).context("Invalid client_auth")?;
        ensure!(msg["type"] == "client_auth", "Expected client_auth");
        let got = msg["confirm"].as_str().context("Missing client confirm")?;
        let expected = confirm_tag(&self.c2h_key, "client-ok", &self.transcript_hash);
        ensure!(
            ct_eq(got.as_bytes(), expected.as_bytes()),
            "Client confirmation failed"
        );
        let mut session = EstablishedSession {
            device_id: self.device_id,
            device_name: self.device_name,
            recv: DirectionalCipher::new(&self.c2h_key),
            send: DirectionalCipher::new(&self.h2c_key),
        };
        let mut reply = json!({"type": "auth_ok"});
        // Only opt-in clients consume sequence zero here. Keep the addresses
        // inside the authenticated channel, even when traversing a relay.
        if msg["wantLan"] == true {
            reply["lanInfo"] = Value::String(session.encrypt_json(&json!({"lan": lan()}))?);
        }
        Ok((session, reply.to_string()))
    }
}

pub fn handle_pair_request(
    msg: &Value,
    host_id: &str,
    host_name: &str,
    host_pub: &str,
    pair_code: &[u8],
) -> Result<HandshakeStep> {
    ensure!(
        msg["v"].as_u64() == Some(PROTOCOL_VERSION),
        "Protocol mismatch"
    );
    let device_id = msg["deviceId"].as_str().context("Missing deviceId")?;
    let device_name = msg["deviceName"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Mobile device");
    let device_pub = msg["devicePub"].as_str().context("Missing devicePub")?;
    let nonce = msg["nonce"].as_str().context("Missing nonce")?;
    let proof = msg["proof"].as_str().context("Missing proof")?;

    ensure!(
        !device_id.is_empty() && device_id.len() <= 128,
        "Invalid deviceId"
    );
    ensure!(device_name.chars().count() <= 80, "Invalid deviceName");
    let _ = decode_public_key(device_pub)?;
    ensure!(b64u_decode(nonce)?.len() == 16, "Invalid nonce");

    let expected = pair_proof(pair_code, "pair-req", host_id, device_id, device_pub, nonce);
    if !ct_eq(proof.as_bytes(), expected.as_bytes()) {
        return Ok(HandshakeStep::Reject {
            reply: json!({"type": "pair_ack", "ok": false, "error": "invalid_code"}).to_string(),
        });
    }
    let ack_proof = pair_ack_proof(pair_code, host_id, device_id, nonce);
    let reply = json!({
        "type": "pair_ack",
        "ok": true,
        "hostId": host_id,
        "hostName": host_name,
        "hostPub": host_pub,
        "proof": ack_proof,
    })
    .to_string();
    Ok(HandshakeStep::Paired {
        device_id: device_id.to_owned(),
        device_name: device_name.to_owned(),
        device_pub: device_pub.to_owned(),
        reply,
    })
}

pub fn handle_hello(
    msg: &Value,
    host_id: &str,
    host_static: &SecretKey,
    device_id: &str,
    device_name: &str,
    device_pub_b64: &str,
) -> Result<HandshakeStep> {
    if msg["v"].as_u64() != Some(PROTOCOL_VERSION) {
        bail!("Protocol version mismatch");
    }
    let eph_client_pub_b64 = msg["ephPub"].as_str().context("Missing ephPub")?;
    let client_nonce_b64 = msg["nonce"].as_str().context("Missing nonce")?;
    let eph_client_pub = decode_public_key(eph_client_pub_b64)?;
    let device_pub = decode_public_key(device_pub_b64)?;
    let client_nonce_raw = b64u_decode(client_nonce_b64)?;
    ensure!(client_nonce_raw.len() == 16, "Invalid client nonce");

    let (eph_host, eph_host_pub_b64) = generate_keypair();
    let host_nonce_raw = random_bytes::<16>();
    let host_nonce_b64 = b64u_encode(&host_nonce_raw);

    let dh1 = ecdh_shared(&eph_host, &eph_client_pub);
    let dh2 = ecdh_shared(host_static, &device_pub);
    let keys = derive_session_keys(
        &dh1,
        &dh2,
        &client_nonce_raw,
        &host_nonce_raw,
        host_id,
        device_id,
        eph_client_pub_b64,
        client_nonce_b64,
        &eph_host_pub_b64,
        &host_nonce_b64,
    );
    let confirm = confirm_tag(&keys.h2c_key, "host-ok", &keys.transcript_hash);
    let reply = json!({
        "type": "hello_ack",
        "ephPub": eph_host_pub_b64,
        "nonce": host_nonce_b64,
        "confirm": confirm,
    })
    .to_string();
    Ok(HandshakeStep::HelloAck {
        pending: PendingHostAuth {
            device_id: device_id.to_owned(),
            device_name: device_name.to_owned(),
            c2h_key: keys.c2h_key,
            h2c_key: keys.h2c_key,
            transcript_hash: keys.transcript_hash,
        },
        reply,
    })
}

/// Client-side handshake helper used by end-to-end integration tests.
#[cfg(test)]
pub fn test_client_handshake(
    host_id: &str,
    device_id: &str,
    host_pub_b64: &str,
    device_static: &SecretKey,
    want_lan: bool,
    mut send_fn: impl FnMut(String),
    mut recv_fn: impl FnMut() -> String,
) -> Result<(EstablishedSession, Option<Value>)> {
    let (eph_client, eph_client_pub_b64) = generate_keypair();
    let client_nonce_raw = random_bytes::<16>();
    let client_nonce_b64 = b64u_encode(&client_nonce_raw);
    send_fn(
        json!({
            "type": "hello",
            "v": PROTOCOL_VERSION,
            "deviceId": device_id,
            "ephPub": eph_client_pub_b64,
            "nonce": client_nonce_b64,
        })
        .to_string(),
    );
    let ack: Value = serde_json::from_str(&recv_fn())?;
    ensure!(ack["type"] == "hello_ack", "Expected hello_ack, got {ack}");
    let eph_host_pub_b64 = ack["ephPub"].as_str().context("Missing host ephPub")?;
    let host_nonce_b64 = ack["nonce"].as_str().context("Missing host nonce")?;
    let host_confirm = ack["confirm"].as_str().context("Missing host confirm")?;

    let eph_host_pub = decode_public_key(eph_host_pub_b64)?;
    let host_pub = decode_public_key(host_pub_b64)?;
    let host_nonce_raw = b64u_decode(host_nonce_b64)?;
    let dh1 = ecdh_shared(&eph_client, &eph_host_pub);
    let dh2 = ecdh_shared(device_static, &host_pub);
    let keys = derive_session_keys(
        &dh1,
        &dh2,
        &client_nonce_raw,
        &host_nonce_raw,
        host_id,
        device_id,
        &eph_client_pub_b64,
        &client_nonce_b64,
        eph_host_pub_b64,
        host_nonce_b64,
    );
    let expected = confirm_tag(&keys.h2c_key, "host-ok", &keys.transcript_hash);
    ensure!(
        ct_eq(host_confirm.as_bytes(), expected.as_bytes()),
        "Host confirm mismatch"
    );

    let client_confirm = confirm_tag(&keys.c2h_key, "client-ok", &keys.transcript_hash);
    let mut auth = json!({"type": "client_auth", "confirm": client_confirm});
    if want_lan {
        auth["wantLan"] = json!(true);
    }
    send_fn(auth.to_string());
    let ok: Value = serde_json::from_str(&recv_fn())?;
    ensure!(ok["type"] == "auth_ok", "Expected auth_ok, got {ok}");
    let mut session = EstablishedSession {
        device_id: device_id.to_owned(),
        device_name: "test".to_owned(),
        recv: DirectionalCipher::new(&keys.h2c_key),
        send: DirectionalCipher::new(&keys.c2h_key),
    };
    let info = ok
        .get("lanInfo")
        .map(|frame| session.decrypt_json(frame.as_str().context("Expected encrypted LAN info")?))
        .transpose()?;
    Ok((session, info))
}
