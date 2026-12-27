<div align="center">
  <img src="build/icons/128x128.png" width="84" height="84" alt="PiDesk" />
  <h1>PiDesk</h1>
  <p><strong>A fast, native desktop workspace for <a href="https://github.com/earendil-works/pi">pi</a>, <a href="https://github.com/openai/codex">Codex CLI</a>, and <a href="https://opencode.ai/">OpenCode</a> coding agents.</strong></p>
  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <a href="https://github.com/lhz3791/PiDesk/releases/latest">
      <img src="https://img.shields.io/github/v/release/lhz3791/PiDesk?style=flat-square&color=2563eb&label=Release" alt="Latest Release" />
    </a>
    <a href="https://github.com/lhz3791/PiDesk/actions/workflows/ci.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/lhz3791/PiDesk/ci.yml?style=flat-square&label=CI" alt="CI" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Linux%20%7C%20Windows%20%7C%20macOS%20%7C%20Android-475569?style=flat-square" alt="Platforms" />
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT License" />
    </a>
  </p>
  <p>
    <a href="#download">Download</a> ·
    <a href="#highlights">Highlights</a> ·
    <a href="#remote-access--mobile-app">Remote Access</a> ·
    <a href="#why-pidesk">Why PiDesk</a> ·
    <a href="#keyboard-shortcuts">Shortcuts</a> ·
    <a href="#build-from-source">Build from Source</a>
  </p>
</div>

<br />

<p align="center">
  <img src="docs/images/split-light.png" alt="PiDesk in light mode with four sessions showing a code diff, API tests, keyboard navigation and documentation" width="100%" />
  <br />
  <sub>Four parallel sessions across Pi, Codex CLI, and OpenCode · <a href="docs/images/split-dark.png">View in dark mode (简体中文)</a></sub>
</p>

## Why PiDesk?

PiDesk brings your local Pi, Codex CLI, and OpenCode sessions into one desktop window. Review a change in one pane while following tests in another project.

- **Keep your CLI setup.** PiDesk connects through `pi --mode rpc`, `codex app-server`, and `opencode acp`. Each CLI manages its own models, credentials, extensions, and history. You can pick up the same work in a terminal.
- **Open long conversations quickly.** PiDesk loads recent messages first and fetches earlier ones as you scroll up. Keep up to four conversations visible at once.
- **Native desktop app.** Built with Tauri and Rust. In-app updates verify the manifest signature and check the package size and SHA-256 digest.
- **Continue from mobile.** Pair your phone with a QR code to access your desktop sessions over LAN or your own end-to-end encrypted relay (`pidesk-relay`), manage multiple computers, and keep working away from your desk.

## Download

Check the [latest release](https://github.com/lhz3791/PiDesk/releases/latest) for available installers. If your platform is missing, check [earlier releases](https://github.com/lhz3791/PiDesk/releases).

| Platform | Installer | Notes |
| --- | --- | --- |
| **Linux (Debian / Ubuntu)** | `pidesk-desktop_*_amd64.deb` | `sudo dpkg -i pidesk-desktop_*.deb` |
| **Linux (Fedora / RHEL / openSUSE)** | `pidesk-desktop-*.x86_64.rpm` | `sudo rpm -Uvh pidesk-desktop-*.rpm` |
| **Windows 10 / 11 (x64)** | `pidesk-desktop_*_x86_64-setup.exe` / `.msi` | Per-user installer, supports silent in-app updates |
| **macOS 12+ (Apple Silicon / Intel)** | `PiDesk_*_aarch64.dmg` / `PiDesk_*_x64.dmg` | Drag `PiDesk.app` into Applications |
| **Android 8.0+ (Mobile App)** | `pidesk-mobile_*.apk` | Direct install; supports multi-host management, QR pairing & signed in-app updates |
| **Relay Server (Linux x64)** | `pidesk-relay_*_linux-x86_64` | Optional self-hosted stateless E2EE WebSocket relay (see [`relay/README.md`](./relay/README.md)) |

> **Prerequisites** — [Node.js 22.12+](https://nodejs.org/) and npm for in-app CLI installation. PiDesk detects existing CLI installations.

### Installing and updating agent CLIs

If the default CLI is missing, choose Pi, OpenCode or Codex CLI on the welcome screen. Click **Install** or **Continue**, then use your existing configuration or enter an API endpoint, key and model ID. Starting the session sets the selected CLI as the default. No terminal or restart is needed.

Open **Settings → Kernel manager** to choose your default CLI, install additional CLIs, or update them individually or together. Select a CLI name to make it the default for new chats. Hover over the folder icon to see the CLI’s configuration directory, or click it to open that directory in your file manager. New installations use npm in your user directory with launchers in `~/.local/bin`. PiDesk discovers them even when this directory is outside your shell’s PATH. Only standalone CLIs are supported.

Automatic updates are off by default and never install missing CLIs. When enabled, PiDesk randomly checks for updates as sessions go idle or the window loses focus. Background checks are at least 12 hours apart and require all sessions to be idle. You can check manually at any time. If Codex has a managed background server, start its update manually because the command can restart that server. Use the original package manager for installations marked as externally managed.

## Highlights

### From one session to four

Review an inline diff alongside the Git file tree and commit history. Drag another session from the sidebar into the conversation to split the view, then drag pane headers to rearrange them.

<p align="center">
  <img src="docs/images/preview-light.png" alt="Collapsed activity, a path search diff, regression tests and the Git panel in PiDesk" width="100%" />
  <br />
  <sub>Light theme · English · <a href="docs/images/preview-dark.png">View in dark mode (简体中文)</a></sub>
</p>

### Follow a reply or read back

- **Check progress.** Consecutive reasoning steps and tool calls share one expandable row. See the current command while it runs, then review the counts or expand the row for details in order.
- **Control scrolling.** Scroll up to pause following. Send a message or steer a running reply to return to the bottom and follow new output. Scroll up again to pause.
- **Read a busy Codex thread.** When Codex reports another writer and saved history is available, PiDesk opens the thread read-only in the same pane and hides the composer. Reopen the session after the lock clears to continue.

### Check context and usage

Click the ring beside the session title to compare current context usage with total tokens for the conversation. The panel shows cache hit rate and total cost when the CLI reports the necessary data. Use **Compact** here if the CLI supports manual compaction.

<p align="center">
  <img src="docs/images/usage-light.png" alt="Sample context usage, token breakdown, total cost and cache hit rate" width="410" />
</p>

Latency and tokens per second appear once a speed reading is available — inline on wide desktop windows, and as a compact floating badge above the top-right corner of the composer on narrow or mobile screens. Short replies delivered in one burst may have no speed reading.

### Remote access & mobile app

Pick up any desktop Pi, Codex CLI, or OpenCode session from your phone without exposing your machine to a third-party cloud:

- **QR pairing & multi-host management.** Enable **Settings → Remote access** on desktop and scan the pairing QR code in the mobile app. Save multiple computers, switch between them, keep the desktop running in the background when closing the window, and revoke paired devices at any time.
- **LAN direct + optional self-hosted relay.** Connects directly over your local network whenever possible, and seamlessly falls back to your own lightweight [`pidesk-relay`](./relay/README.md) (~800 KB single Rust binary) deployed on any Linux VPS behind Caddy or Nginx (`wss://`) when away from home.
- **End-to-end encrypted.** All prompts, replies, tool outputs, and history are encrypted between your desktop and phone using ECDH P-256 + HKDF-SHA256 + AES-256-GCM. The relay only forwards opaque ciphertext frames and supports an optional shared token (`PIDESK_RELAY_SECRET`).
- **Mobile-first composer & in-app updates.** Secondary kernel options (thinking level, mode, approval policy, sandbox) fold cleanly into a single options tray on mobile screens without dropping any capability, and the Android APK checks and verifies signed updates directly from GitHub Releases.

### Work with your projects

- Choose the CLI, model, and reasoning effort in the composer. Manage providers and MCP servers in Settings.
- Open and edit files, switch branches, compare diffs, and browse commits in the right panel. Drag files into the composer or paste images.
- Search the current conversation with `Ctrl/⌘+F`. Where supported, fork from an earlier turn, revert a message, or steer a running reply.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | Send a prompt or steer an active reply when supported |
| `Shift+Enter` | Insert newline |
| `Esc` | Abort active run / close menu or dialog / exit selection mode |
| `Cmd/Ctrl+N` | Start a session with the active CLI |
| `Cmd/Ctrl+O` | Open workspace folder |
| `Cmd/Ctrl+F` | Search inside the current transcript |
| `Cmd/Ctrl+P` | Cycle models in the active CLI (Pi and OpenCode use favorites when set) |
| `Cmd/Ctrl+1..9` | Jump to an open workspace folder |
| `Cmd/Ctrl+S` | Save the open file in edit mode |
| `Cmd/Ctrl+A` | Select all sessions (in selection mode) |
| `Delete` / `Backspace` | Delete selected sessions (in selection mode) |
| `Cmd/Ctrl+Shift+Backspace` | Delete selected sessions |

## Build from Source

<details>
<summary><strong>Linux, Windows, and macOS build instructions</strong></summary>

### Linux (Primary Platform)

Requires stable Rust/Cargo, Node.js 22.12+, WebKitGTK 4.1 & GTK 3 dev headers (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`), Linux 5.6+ (`openat2`), and `xdg-open`, `notify-send`, `xclip`.

```bash
npm install
npm run tauri:dev     # build and launch the debug app
npm run tauri:build   # build WebView assets, helper, and Rust debug binary
npm run tauri:deb     # build .deb package -> release/
npm run tauri:rpm     # build .rpm package -> release/ (requires rpmbuild)
npm run verify        # ESLint, Prettier, TypeScript, and Vitest
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### Windows 10 / 11

Requires Node.js 22.12+, stable Rust (`x86_64-pc-windows-msvc`) with Visual Studio C++ Build Tools, and WebView2 Runtime.

```powershell
npm install
npm run tauri:dev
npm run tauri:win:installer
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### macOS 12+

Requires Node.js 22.12+, stable Rust (`aarch64-apple-darwin` / `x86_64-apple-darwin`), and Xcode Command Line Tools.

```bash
npm install
npm run tauri:dev
npm run tauri:mac:installer
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### Android Mobile App & Relay Server

Building the Android APK requires JDK 17 and Android SDK (API 35). Building the standalone relay server requires only stable Rust/Cargo.

```bash
npm run mobile:apk                                      # build WebView assets, run unit tests & assemble APK
cargo build --locked --release --manifest-path relay/Cargo.toml
cargo test --locked --manifest-path relay/Cargo.toml
```

See [`relay/README.md`](./relay/README.md) for systemd, Caddy, and Nginx deployment templates.

</details>

<details>
<summary><strong>Architecture & Technical Details</strong></summary>

```text
src-tauri/              Cross-platform Tauri/Rust host, native agent drivers, and system services
  src/
    pi_backend.rs       Pi RPC driver (`pi --mode rpc`)
    codex_backend*      Codex app-server driver (`codex app-server --stdio`)
    acp_backend*        ACP driver (`opencode acp` and compatible agents)
    harness*            Built-in harness registry, CLI probing, and capabilities
    session_index*      Local index & remote sync for Codex/ACP sessions
    agent*              Three-phase open, idle process reuse, reaping, and lifecycle
    remote/             LAN WebSocket host, E2EE pairing/crypto, QR generator & relay client
mobile/                 Native Android client (Jetpack Compose + WebViewAssetLoader + signed updater)
relay/                  Standalone stateless E2EE WebSocket relay binary & deploy configs (systemd/Caddy/Nginx)
src/
  main/                 One-shot Node compatibility helper (config.cjs)
    tauri.ts            stdin JSON helper invoked by the Rust host
    app/                settings, workspaces, and helper state
    features/runtime/   CLI discovery and runtime resolution
    features/sessions/  reads and edits pi's session JSONL files
    features/           git, mcp (Pi/Codex/OpenCode), providers, trust, updates, workspace
    platform/           host adapters including atomic-write, codex-toml, opencode-config
  renderer/src/
    app/                window shell, Tauri IPC bridge, details cache, Zustand store
    features/chat/      transcript, path cache, tail pagination, composer, event folding
    features/sessions/  sidebar tree, harness badges, previews, and session actions
    features/split/     side-by-side panes with independent live state
    features/           workspace, viewer, models, settings, dialogs, status, notices
    shared/{ui,lib}/    reusable widgets and pure helpers
    i18n/               English & Simplified Chinese message catalogue
  shared/protocol/      IPC contract and unified wire-protocol types
  shared/domain/        pure harness, settings, content, error, and compaction helpers
```

- **Zero Injection & Zero Duplication** — PiDesk never injects hidden prompts or custom extensions into your agents. Model calls, tools, permissions, context compaction, and queues remain entirely owned by the active harness.
- **Dormant Startup, In-Place Reuse & Tail Pagination** — Cold launch displays local history immediately without spawning `pi`; switching reuses idle live processes across Pi/Codex/OpenCode, paints path-cached previews immediately, and loads long transcripts tail-first with on-demand pagination. Idle `pi` children can receive an optional async V8 GC hint (`PIDESK_IDLE_GC=0` disables it) and tool payloads >= 1 KiB are served on demand from a bounded temporary store.
- **CLI Resolution Order** — `PIDESK_CLI` (or `piCliPath`) -> bundled `resources/pi-cli/cli.js` -> workspace `node_modules/@earendil-works/pi-coding-agent` -> `pi` on `PATH` -> newest release under `~/.pi/agent/install/releases/`.
- **Linux Environment Tweaks** — `PIDESK_GTK_BACKGROUND=1` restores GTK's background fill behind WebKit, `PIDESK_CURSOR_BLINK=1` restores GTK caret blinking, and `GTK_USE_PORTAL=0` prefers GTK's built-in file chooser over `xdg-desktop-portal`.

</details>

<details>
<summary><strong>Security & Project Trust</strong></summary>

`pi` runs commands and edits files with your user account's permissions, and PiDesk does not add a sandbox around it. Opening a workspace grants session-scoped approval for its `.pi` resources (with a dismissible notice to make the choice permanent or decline it); review untrusted repositories' `.pi` directories before opening them. See pi's [security documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md).

PiDesk itself enforces a strict WebView CSP, scopes file/Git/opener operations to open workspaces (`openat2` + `RESOLVE_BENEATH` on Linux), and verifies every in-app update with an Ed25519 signature, exact byte size, and SHA-256 checksum before installation.

</details>

## License

[MIT](./LICENSE) — PiDesk is an unofficial community client and is not affiliated with the [pi](https://github.com/earendil-works/pi) project.
