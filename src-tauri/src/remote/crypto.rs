//! Remote Protocol v1 cryptography: ECDH P-256, RFC 2104 HMAC-SHA256,
//! RFC 5869 HKDF-SHA256, and AES-256-GCM with monotonic directional counters.
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use p256::{
    ecdh::diffie_hellman,
    elliptic_curve::sec1::{FromEncodedPoint, ToEncodedPoint},
    EncodedPoint, PublicKey, SecretKey,
};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};

pub const AAD_V1: &[u8] = b"pidesk-v1";

pub fn b64u_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn b64u_decode(s: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(s)
        .context("Invalid base64url encoding")
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    OsRng.fill_bytes(&mut out);
    out
}

#[cfg(test)]
pub fn random_b64u<const N: usize>() -> String {
    b64u_encode(&random_bytes::<N>())
}

pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= (a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0)) as usize;
    }
    diff == 0
}

pub fn generate_keypair() -> (SecretKey, String) {
    let secret = SecretKey::random(&mut OsRng);
    let pub_b64 = encode_public_key(&secret.public_key());
    (secret, pub_b64)
}

pub fn encode_secret_key(secret: &SecretKey) -> String {
    b64u_encode(&secret.to_bytes())
}

pub fn decode_secret_key(s: &str) -> Result<SecretKey> {
    let raw = b64u_decode(s)?;
    ensure!(raw.len() == 32, "Invalid P-256 private key length");
    SecretKey::from_slice(&raw).context("Invalid P-256 private key")
}

pub fn encode_public_key(pub_key: &PublicKey) -> String {
    let point = pub_key.to_encoded_point(false);
    b64u_encode(point.as_bytes())
}

pub fn decode_public_key(s: &str) -> Result<PublicKey> {
    let raw = b64u_decode(s)?;
    ensure!(raw.len() == 65 && raw[0] == 0x04, "Invalid P-256 public key");
    let point = EncodedPoint::from_bytes(&raw).context("Invalid EC point")?;
    Option::from(PublicKey::from_encoded_point(&point)).context("EC point not on P-256")
}

pub fn ecdh_shared(secret: &SecretKey, peer_pub: &PublicKey) -> [u8; 32] {
    let shared = diffie_hellman(secret.to_nonzero_scalar(), peer_pub.as_affine());
    let mut out = [0u8; 32];
    let raw: &[u8] = shared.raw_secret_bytes().as_ref();
    out.copy_from_slice(raw);
    out
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// RFC 2104 HMAC-SHA256 implemented directly over `sha2::Sha256`.
pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut key_block = [0u8; BLOCK];
    if key.len() > BLOCK {
        key_block[..32].copy_from_slice(&sha256(key));
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let outer_hash = outer.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer_hash);
    out
}

/// RFC 5869 HKDF-SHA256 producing 64 bytes (`c2hKey || h2cKey`).
pub fn hkdf_sha256_64(ikm: &[u8], salt: &[u8], info: &[u8]) -> [u8; 64] {
    let prk = hmac_sha256(salt, ikm);
    let mut t1_in = Vec::with_capacity(info.len() + 1);
    t1_in.extend_from_slice(info);
    t1_in.push(1);
    let t1 = hmac_sha256(&prk, &t1_in);

    let mut t2_in = Vec::with_capacity(32 + info.len() + 1);
    t2_in.extend_from_slice(&t1);
    t2_in.extend_from_slice(info);
    t2_in.push(2);
    let t2 = hmac_sha256(&prk, &t2_in);

    let mut okm = [0u8; 64];
    okm[..32].copy_from_slice(&t1);
    okm[32..].copy_from_slice(&t2);
    okm
}

pub fn transcript_hash(
    host_id: &str,
    device_id: &str,
    eph_client_pub: &str,
    client_nonce: &str,
    eph_host_pub: &str,
    host_nonce: &str,
) -> String {
    let msg = format!(
        "pidesk-v1|{host_id}|{device_id}|{eph_client_pub}|{client_nonce}|{eph_host_pub}|{host_nonce}"
    );
    b64u_encode(&sha256(msg.as_bytes()))
}

pub struct SessionKeys {
    pub c2h_key: [u8; 32],
    pub h2c_key: [u8; 32],
    pub transcript_hash: String,
}

pub fn derive_session_keys(
    dh1: &[u8; 32],
    dh2: &[u8; 32],
    client_nonce_raw: &[u8],
    host_nonce_raw: &[u8],
    host_id: &str,
    device_id: &str,
    eph_client_pub: &str,
    client_nonce_b64: &str,
    eph_host_pub: &str,
    host_nonce_b64: &str,
) -> SessionKeys {
    let mut ikm = [0u8; 64];
    ikm[..32].copy_from_slice(dh1);
    ikm[32..].copy_from_slice(dh2);
    let mut salt = Vec::with_capacity(client_nonce_raw.len() + host_nonce_raw.len());
    salt.extend_from_slice(client_nonce_raw);
    salt.extend_from_slice(host_nonce_raw);
    let info = format!("pidesk-remote-v1|{host_id}|{device_id}");
    let okm = hkdf_sha256_64(&ikm, &salt, info.as_bytes());
    let mut c2h_key = [0u8; 32];
    let mut h2c_key = [0u8; 32];
    c2h_key.copy_from_slice(&okm[..32]);
    h2c_key.copy_from_slice(&okm[32..]);
    let transcript = transcript_hash(
        host_id,
        device_id,
        eph_client_pub,
        client_nonce_b64,
        eph_host_pub,
        host_nonce_b64,
    );
    SessionKeys {
        c2h_key,
        h2c_key,
        transcript_hash: transcript,
    }
}

pub fn confirm_tag(key: &[u8; 32], label: &str, transcript_hash_b64: &str) -> String {
    let msg = format!("{label}|{transcript_hash_b64}");
    b64u_encode(&hmac_sha256(key, msg.as_bytes()))
}

pub fn pair_proof(
    pair_code: &[u8],
    label: &str,
    host_id: &str,
    device_id: &str,
    device_pub: &str,
    nonce: &str,
) -> String {
    let msg = format!("{label}|{host_id}|{device_id}|{device_pub}|{nonce}");
    b64u_encode(&hmac_sha256(pair_code, msg.as_bytes()))
}

pub fn pair_ack_proof(
    pair_code: &[u8],
    host_id: &str,
    device_id: &str,
    nonce: &str,
) -> String {
    let msg = format!("pair-ack|{host_id}|{device_id}|{nonce}");
    b64u_encode(&hmac_sha256(pair_code, msg.as_bytes()))
}

fn nonce_from_seq(seq: u64) -> [u8; 12] {
    let mut out = [0u8; 12];
    out[4..12].copy_from_slice(&seq.to_be_bytes());
    out
}

/// Stateful directional AES-256-GCM cipher enforcing strictly monotonic sequence numbers.
pub struct DirectionalCipher {
    cipher: Aes256Gcm,
    next_seq: u64,
}

impl DirectionalCipher {
    pub fn new(key: &[u8; 32]) -> Self {
        Self {
            cipher: Aes256Gcm::new_from_slice(key).expect("AES-256 key length"),
            next_seq: 0,
        }
    }

    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<(u64, String)> {
        let seq = self.next_seq;
        self.next_seq = self
            .next_seq
            .checked_add(1)
            .context("Sequence counter overflow")?;
        let nonce_bytes = nonce_from_seq(seq);
        let nonce = Nonce::from(nonce_bytes);
        let ct = self
            .cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: plaintext,
                    aad: AAD_V1,
                },
            )
            .map_err(|_| anyhow::anyhow!("Encryption failed"))?;
        Ok((seq, b64u_encode(&ct)))
    }

    pub fn decrypt(&mut self, seq: u64, ct_b64: &str) -> Result<Vec<u8>> {
        if seq != self.next_seq {
            bail!("Unexpected sequence number: expected {}, got {seq}", self.next_seq);
        }
        let ct = b64u_decode(ct_b64)?;
        let nonce_bytes = nonce_from_seq(seq);
        let nonce = Nonce::from(nonce_bytes);
        let pt = self
            .cipher
            .decrypt(
                &nonce,
                Payload {
                    msg: &ct,
                    aad: AAD_V1,
                },
            )
            .map_err(|_| anyhow::anyhow!("Decryption failed"))?;
        self.next_seq = self
            .next_seq
            .checked_add(1)
            .context("Sequence counter overflow")?;
        Ok(pt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_cross_language_vector() {
        let host_id = "00000000-0000-4000-8000-000000000001";
        let device_id = "00000000-0000-4000-8000-000000000002";
        let host_static = SecretKey::from_slice(&[0x11; 32]).unwrap();
        let dev_static = SecretKey::from_slice(&[0x22; 32]).unwrap();
        let eph_host = SecretKey::from_slice(&[0x33; 32]).unwrap();
        let eph_client = SecretKey::from_slice(&[0x44; 32]).unwrap();
        let client_nonce = [0x55u8; 16];
        let host_nonce = [0x66u8; 16];
        let pair_code = [0x77u8; 32];

        let eph_host_pub = encode_public_key(&eph_host.public_key());
        let eph_client_pub = encode_public_key(&eph_client.public_key());
        let dev_pub = encode_public_key(&dev_static.public_key());
        let client_nonce_b64 = b64u_encode(&client_nonce);
        let host_nonce_b64 = b64u_encode(&host_nonce);

        let dh1_host = ecdh_shared(&eph_host, &eph_client.public_key());
        let dh1_client = ecdh_shared(&eph_client, &eph_host.public_key());
        assert_eq!(dh1_host, dh1_client);

        let dh2_host = ecdh_shared(&host_static, &dev_static.public_key());
        let dh2_client = ecdh_shared(&dev_static, &host_static.public_key());
        assert_eq!(dh2_host, dh2_client);

        let keys = derive_session_keys(
            &dh1_host,
            &dh2_host,
            &client_nonce,
            &host_nonce,
            host_id,
            device_id,
            &eph_client_pub,
            &client_nonce_b64,
            &eph_host_pub,
            &host_nonce_b64,
        );
        let host_confirm = confirm_tag(&keys.h2c_key, "host-ok", &keys.transcript_hash);
        let client_confirm = confirm_tag(&keys.c2h_key, "client-ok", &keys.transcript_hash);
        let req_proof = pair_proof(
            &pair_code,
            "pair-req",
            host_id,
            device_id,
            &dev_pub,
            &client_nonce_b64,
        );
        let ack_proof = pair_ack_proof(&pair_code, host_id, device_id, &client_nonce_b64);

        let plaintext = br#"{"kind":"ping","ts":42}"#;
        let mut enc = DirectionalCipher::new(&keys.c2h_key);
        let (seq, ct) = enc.encrypt(plaintext).unwrap();
        assert_eq!(seq, 0);
        let mut dec = DirectionalCipher::new(&keys.c2h_key);
        assert_eq!(dec.decrypt(seq, &ct).unwrap(), plaintext);
        // Replay rejected
        assert!(dec.decrypt(0, &ct).is_err());

        // Pinned constants mirrored verbatim in mobile RemoteCryptoTest.kt.
        assert_eq!(
            encode_public_key(&host_static.public_key()),
            "BAIX5hfwtkQ5KCePlpmeaaI6TywVK99tbN9m5bgCgtTtGUp968uXcS0t2jyoWqh2Wlb0X8dYWZZS8ol8ZTBuV5Q"
        );
        assert_eq!(
            dev_pub,
            "BNZak5d8qj0bCBhS_1ennkZfFmBXcwS66tUF3TpIWJzzUBheiVNy32Ih6joTdVfkc_3bZ1XwW9UHw8Uz_OnJEoU"
        );
        assert_eq!(
            eph_host_pub,
            "BFGnWAgziY6hsYPL1zUKQJkHjG7xweGOlwzXaDA18l59ARBSJxKwtafP8IFoVIaYSpTmgx7axG5zYPqdg0p6gaE"
        );
        assert_eq!(
            eph_client_pub,
            "BFs2iQ2svXyalrt0oe4os9LXW3LgmiDvJc-Ob9ip8DUNDhS-2NRoKjTYNTi9_1uW6JpmZuwNtXRdAvoSEAct91o"
        );
        assert_eq!(b64u_encode(&dh1_host), "Ujj5-VaBLnWRiJU5D6BXogY6pm1NXu--bs3PeDQtKSI");
        assert_eq!(b64u_encode(&dh2_host), "zPwmH1gZPJjKStSlO7rG8O4pvE1IQ4CQRGkIYiynmvY");
        assert_eq!(keys.transcript_hash, "1jKnpEzRgo1zdF11e90YsXOOPGPQlCf9iXDhaFFnMfw");
        assert_eq!(b64u_encode(&keys.c2h_key), "cakxSBQXwFcGVE1qwtaEe-82mVpx_3kIvk7QT2NmCr8");
        assert_eq!(b64u_encode(&keys.h2c_key), "9MC6MK5zO72tSX77ny7GJ26dbW88Y6z37_uGgCwhmsw");
        assert_eq!(host_confirm, "Q3unnIoF4QuVSH9wosVO5B_ivX_SdRaedWDXQ6U_JLw");
        assert_eq!(client_confirm, "p28Dtczrmv9FEVMSzozGx2p0ah3Nb0Rdfa17E2GLIRw");
        assert_eq!(req_proof, "RadcUzhIpg7vD_jDNFZbbOhp9feZ7DGdYT79t6IrZNk");
        assert_eq!(ack_proof, "QKGoxKgHrBH8IocGknhCQpiFSu3dj7L7kVjBdFbATK4");
        assert_eq!(ct, "RZQjs6S4GM9gr-bBF2lOxfAk59_IVu_mZyoZGB20Ll4ArSQmI08G");
    }
}
