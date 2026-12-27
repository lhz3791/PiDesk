# pidesk-relay

Ultra-lightweight, stateless WebSocket relay for PiDesk remote access.

All conversation data, tool outputs, and prompts are end-to-end encrypted (ECDH P-256 + HKDF-SHA256 + AES-256-GCM) between your desktop PiDesk and your mobile app. The relay only forwards opaque ciphertext frames based on `hostId` and `connId`.

## Build

```bash
cargo build --release --manifest-path relay/Cargo.toml
```

Binary output: `relay/target/release/pidesk-relay`.

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PIDESK_RELAY_BIND` | `0.0.0.0:8787` | Listen address |
| `PIDESK_RELAY_SECRET` | _(empty)_ | Shared token required for both host and mobile clients (strongly recommended) |
| `PIDESK_RELAY_MAX_FRAME_MB` | `16` | Maximum WebSocket frame size in MB |
| `PIDESK_RELAY_HEARTBEAT_SECS` | `30` | Ping interval (idle disconnect after 3x interval) |

## Server deployment (any Linux VPS / cloud host)

1. Copy `pidesk-relay` to `/usr/local/bin/pidesk-relay` on your Linux server (`chmod +x`).
2. Create `/etc/pidesk-relay.env`:

   ```env
   PIDESK_RELAY_BIND=127.0.0.1:8787
   PIDESK_RELAY_SECRET=replace-with-a-random-32-char-secret
   ```

   *(If you do not have a domain yet, bind `0.0.0.0:8787` and open TCP 8787 in your server firewall / cloud security group; traffic is still E2EE between desktop and phone.)*

3. Install the systemd unit:

   ```bash
   sudo cp relay/deploy/pidesk-relay.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now pidesk-relay
   sudo systemctl status pidesk-relay
   ```

4. If you have a domain, put Caddy (`relay/deploy/Caddyfile`) or Nginx (`relay/deploy/nginx.conf`) in front to serve `wss://relay.example.com/ws`.
5. Enter `wss://relay.example.com/ws` (or `ws://<SERVER_IP>:8787`) and the same `PIDESK_RELAY_SECRET` in PiDesk desktop **Settings → Remote access**.
