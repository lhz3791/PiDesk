<div align="center">
  <h1><img src="build/icons/128x128.png" width="42" height="42" align="absmiddle" alt="" /> PiDesk</h1>
  <p><strong><a href="https://github.com/earendil-works/pi">Pi</a>, <a href="https://github.com/openai/codex">Codex CLI</a> and <a href="https://opencode.ai/">OpenCode</a> in one app</strong><br />
  View up to four chats side by side. Switch computers and agents from one Android phone.</p>
  <p>
    <strong><a href="https://github.com/lhz3791/PiDesk/releases/latest">Download</a></strong> ·
    <a href="#quick-start">Desktop</a> ·
    <a href="#pair-your-first-computer-and-add-more">Android</a> ·
    <a href="./README.zh-CN.md">简体中文</a>
  </p>
</div>

<p align="center">
  <img src="docs/images/workspace.svg" width="100%" alt="One Android phone connects to three computers running PiDesk. Codex CLI is open on macOS, OpenCode on Windows and Pi on Linux. The phone shows remote chats and the agent picker." />
</p>

## Control multiple computers from one phone

**Continue a chat from your phone.** Ask Codex CLI to fix path search on the Mac mini. Check the OpenCode build on the Windows laptop, then see how Pi’s tests went on Ubuntu. Tap the back arrow to switch computers. Tasks keep running on each machine.

**Switch agents on the same computer.** Want OpenCode to test the changes Codex CLI made on the Mac mini? Once the chat is idle, tap the agent name at the top left of the message box and choose another available CLI. PiDesk opens a fresh chat in the same project and keeps your original chat and default CLI intact.

<details>
<summary><strong>See the Android app · Devices, chat and agent picker</strong></summary>

<p align="center">
  <img src="docs/images/devices-dark-en.png" width="264" alt="Android device list showing five paired computers, four online, with connection type, running sessions and available CLIs" />
  <img src="docs/images/mobile-dark-en.png" width="264" alt="The Ubuntu workstation's path search session open on Android with a diff and a follow-up question" />
  <img src="docs/images/kernel-switch-dark-en.png" width="264" alt="Mobile agent menu with Pi active and Codex CLI and OpenCode available" />
  <br />
  <sub>Open the Ubuntu workstation, then tap Pi above the message box to see the other available agents. The Android device list uses Chinese labels.</sub>
</p>

Each device lists its available agents and running session count. Use the three-dot menu to rename or pin a computer. Long-press and drag to reorder devices within a group. Tap a session notification to jump to the conversation on the right computer.

</details>

### Pair your first computer and add more

1. **On the desktop**, turn on **Settings → Remote access**. A pairing QR code appears automatically. Enable **Keep running in background** to stay connected after closing the window.
2. **On Android**, install the [PiDesk APK](#download) and join the same local network. Tap **扫码添加电脑** (Scan to add a computer) and scan the code.
3. **For each additional computer**, enable remote access on that machine and tap **+ → 扫一扫** (Scan) on your phone. You can also choose **手动配对** (Manual pairing) and paste the pairing code.

Connect directly over your LAN or [set up your own relay](./relay/README.md) for access across networks. Session content is encrypted end to end between phone and computer. The relay forwards ciphertext. You can revoke phone access on each computer independently.

## Quick start

**You only need one CLI.** PiDesk uses your local installation, including its models, credentials, extensions and history. You can return to the same session in your terminal. PiDesk adds no hidden prompts or extensions by default.

<p align="center">
  <img src="docs/images/split-dark-en.png" alt="Four PiDesk panes show a path search diff, API tests, keyboard navigation and a documentation example across three projects" width="100%" />
  <br />
  <sub>Four sessions for one feature. Pi updates path search and its docs, Codex tests the API, and OpenCode adds keyboard controls.</sub>
</p>

1. **[Install PiDesk](#download).** The desktop app needs [Node.js 22.12+](https://nodejs.org/). PiDesk detects installed CLIs. If you're starting fresh, choose one on the welcome screen, click **Install** and connect a model.
2. **Open a project** with `Ctrl/⌘+O`. Pick a saved session or press `Ctrl/⌘+N` to start one. Choose the CLI, model and, where supported, reasoning effort in the composer.
3. **Try a split view.** Send the first prompt below, then start a second chat in the same project and send the second prompt. Drag the first chat from the sidebar into the conversation. Drag pane headers to rearrange them.

| Session | Try this prompt |
| --- | --- |
| Find the code | Where does this project handle search? Trace one query from input to results. Don't edit files. |
| Check coverage | Which tests cover search? Look for missing cases involving case sensitivity and spaces. Don't edit files. |

Substitute any feature in your project for “search.” Mix CLIs and projects in the same window. To switch agents on desktop, click the agent name at the top left of the message box. Select a pane to direct your next message to that session. Other sessions keep running.

## Review changes

Open **Git** on the right to compare the agent's reply with the actual changes. Select a file to inspect its diff, expand **History** to check earlier commits or click the branch name to switch branches. Edit code directly in **Files**. To ask about a change, drag a file into the composer or paste a screenshot of the error.

<p align="center">
  <img src="docs/images/preview-dark-en.png" alt="A follow-up about spaces in search paths, with an inline diff, the changed files and Git commit history" width="100%" />
</p>

### Find the turn that matters

- **Check what ran.** Expand the activity summary to see the commands and their output in order. Scroll up to pause automatic scrolling while a reply streams.
- **Return to a decision.** Search session titles across projects with the magnifying glass, then use `Ctrl/⌘+F` inside the conversation. Long sessions open at the latest messages and load earlier turns as you scroll up.
- **Try another approach.** Where the CLI supports it, fork from an earlier prompt, take back a message or steer a running reply. If another process is writing to a Codex thread, PiDesk can show its saved history read-only. Reopen it once the lock clears.

### Check context and cost

Click the ring beside the session title. In this example, the current context holds **64k of 200k tokens**. The **110k** total counts usage across the whole conversation, including cache reads and writes.

<p align="center">
  <img src="docs/images/usage-dark-en.png" alt="Example usage panel with 32% context used, billed tokens by category, cost and cache hit rate" width="410" />
</p>

Cost, cache data and manual compaction depend on the CLI and provider. When there is enough streaming data, the composer also shows time to first token and tokens per second.

## Download

<p align="center">
  <a href="https://github.com/lhz3791/PiDesk/releases/latest"><img src="https://img.shields.io/github/v/release/lhz3791/PiDesk?style=flat-square&color=2563eb&label=Download" alt="Download the latest release" /></a>
  <a href="#download"><img src="https://img.shields.io/badge/Linux%20%7C%20Windows%20%7C%20macOS%20%7C%20Android-334155?style=flat-square" alt="Linux, Windows, macOS and Android" /></a>
  <a href="https://github.com/lhz3791/PiDesk/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lhz3791/PiDesk/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT license" /></a>
</p>

Choose your package in **[GitHub Releases](https://github.com/lhz3791/PiDesk/releases/latest)**. If a build is missing, check [earlier releases](https://github.com/lhz3791/PiDesk/releases).

| Platform | Package | Installation |
| --- | --- | --- |
| Debian / Ubuntu · x64 | `pidesk-desktop_*_amd64.deb` | `sudo dpkg -i pidesk-desktop_*.deb` |
| Fedora / RHEL / openSUSE · x64 | `pidesk-desktop-*.x86_64.rpm` | `sudo rpm -Uvh pidesk-desktop-*.rpm` |
| Windows 10 / 11 · x64 | `*-setup.exe` or `.msi` | Run the installer |
| macOS 12+ | `*_aarch64.dmg` (Apple Silicon) or `*_x64.dmg` (Intel) | Drag PiDesk into Applications |
| Android 8.0+ | `pidesk-mobile_*.apk` | [Pair computers](#pair-your-first-computer-and-add-more) |
| Optional relay · Linux x64 | `pidesk-relay_*_linux-x86_64` | [Deployment guide](./relay/README.md) |

**Desktop prerequisites** include [Node.js 22.12+](https://nodejs.org/) and, for installing CLIs in PiDesk, npm. Use standalone CLIs. Before opening an unfamiliar project with Pi, review its `.pi` directory. Pi runs with your user permissions.

<details>
<summary><strong>Set up models, manage CLIs and configure updates</strong></summary>

If the default CLI is missing, choose Pi, OpenCode or Codex CLI on the welcome screen. Select **Install** or **Continue**, then use your existing settings or enter an API endpoint, key and model ID. Starting the session sets that CLI as the default.

Open **Settings → Kernel manager** to change the default, install another CLI, open its configuration folder or update installed CLIs. In Settings you can also manage model providers, MCP servers and local skills for supported CLIs.

New installations use npm in your user directory with launchers in `~/.local/bin`. PiDesk discovers them even when this directory is outside your shell’s PATH.

Automatic updates are off by default and never install missing CLIs. When enabled, PiDesk randomly checks for updates as sessions go idle or the window loses focus. Background checks are at least 12 hours apart and require all sessions to be idle. You can check manually at any time. If Codex has a managed background server, start its update manually because the command can restart that server. Use the original package manager for installations marked as externally managed.

Both the desktop and Android apps verify signatures for in-app updates.

</details>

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
