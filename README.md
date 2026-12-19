<div align="center">
  <img src="build/icons/128x128.png" width="84" height="84" alt="PiDesk" />
  <h1>PiDesk</h1>
  <p><strong>A fast, native desktop workspace for the <a href="https://github.com/earendil-works/pi">pi</a> coding agent.</strong></p>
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
    <img src="https://img.shields.io/badge/Platform-Linux%20%7C%20Windows%20%7C%20macOS-475569?style=flat-square" alt="Platforms" />
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT License" />
    </a>
  </p>
  <p>
    <a href="#download">Download</a> ·
    <a href="#highlights">Highlights</a> ·
    <a href="#why-pidesk">Why PiDesk</a> ·
    <a href="#keyboard-shortcuts">Shortcuts</a> ·
    <a href="#build-from-source">Build from Source</a>
  </p>
</div>

<br />

<p align="center">
  <img src="docs/images/split-light.png" alt="PiDesk in light mode with four sessions showing a code diff, API tests, keyboard navigation and documentation" width="100%" />
  <br />
  <sub>Four sessions across three projects · <a href="docs/images/split-dark.png">View in dark mode (简体中文)</a></sub>
</p>

## Why PiDesk?

PiDesk gives your local `pi` coding agent a calm, fast desktop interface without getting in the way of `pi` itself.

- **Lightweight & Native (Tauri + Rust)** — ~2 MB installer, instant dormant startup, and low idle memory. No Electron overhead.
- **100% Native `pi` Compatibility** — Spawns your own `pi --mode rpc` binary directly. Your models, auth credentials, extensions, skills, MCP servers, and `.jsonl` sessions remain authoritative — resume any session in the `pi` CLI at any time with zero migration.
- **Built for Parallel Workflows** — Manage multiple repositories in one project tree, run concurrent sessions in the background, and watch up to 4 live panes side by side.
- **Zero-Friction Signed Updates** — Automatic Ed25519-verified in-app updates powered by GitHub Releases across Linux, Windows, and macOS.

## Download

Grab the latest prebuilt installer for your platform from **[GitHub Releases](https://github.com/lhz3791/PiDesk/releases/latest)**:

| Platform | Installer | Notes |
| --- | --- | --- |
| **Linux (Debian / Ubuntu)** | `pidesk-desktop_*_amd64.deb` | `sudo dpkg -i pidesk-desktop_*.deb` |
| **Linux (Fedora / RHEL / openSUSE)** | `pidesk-desktop-*.x86_64.rpm` | `sudo rpm -Uvh pidesk-desktop-*.rpm` |
| **Windows 10 / 11 (x64)** | `pidesk-desktop_*_x86_64-setup.exe` / `.msi` | Per-user installer, supports silent in-app updates |
| **macOS 12+ (Apple Silicon / Intel)** | `PiDesk_*_aarch64.dmg` / `PiDesk_*_x64.dmg` | Drag `PiDesk.app` into Applications |

> **Prerequisites:** [Node.js 22.12+](https://nodejs.org/) and a local `pi` installation (`npm i -g @earendil-works/pi-coding-agent` with credentials configured via `pi auth`).

## Highlights

### From one session to four

Review an inline diff alongside the Git file tree and commit history. Drag another session from the sidebar into the conversation to split the view, then drag pane headers to rearrange them.

<p align="center">
  <img src="docs/images/preview-light.png" alt="A PiDesk session showing a search fix, its regression tests and Git changes" width="100%" />
  <br />
  <sub>Light theme · English · <a href="docs/images/preview-dark.png">View in dark mode (简体中文)</a></sub>
</p>

### What You Can Do

- **Multi-Project Tree & Split View** — Keep multiple repositories open in one sidebar, grouped by day with pinned sessions and live background activity badges. Open up to 4 sessions side by side, even across different projects.
- **Readable Transcripts & Inline Diffs** — Streaming Markdown with syntax highlighting, auto-folded reasoning blocks, bounded tool previews, and inline red/green unified diffs right inside `edit` tool chips.
- **Built-in Files & Git Panel** — Browse and edit workspace files with syntax highlighting, switch Git branches, inspect unified or split diffs, search commit history, and trigger one-click AI commits.
- **Models, Cost & MCP Settings** — Switch provider/model and thinking level directly from the composer, inspect per-model token & cost breakdowns, and manage `models.json` providers and `mcp.json` servers visually.
- **Full Session Control** — Fork from any earlier turn, revert a prompt cleanly, explore the session tree, archive/restore or batch-clean sessions (OS trash first), search inside transcripts (`Ctrl/⌘+F`), and auto-continue interrupted turns.
- **Rich Input & Native Extension UI** — Paste or attach up to 8 images (10 MB each), attach file path references from the file picker or workspace panels, steer active runs mid-stream, and answer `pi` extension prompts through native dialogs.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | Send prompt (steers immediately when a run is active) |
| `Shift+Enter` | Insert newline |
| `Esc` | Abort active run / close menu or dialog / exit selection mode |
| `Cmd/Ctrl+N` | New session |
| `Cmd/Ctrl+O` | Open workspace folder |
| `Cmd/Ctrl+F` | Search inside the current transcript |
| `Cmd/Ctrl+P` | Cycle scoped models |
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

</details>

<details>
<summary><strong>Architecture & Technical Details</strong></summary>

```text
src-tauri/              Cross-platform Tauri/Rust host, pi RPC children, and native services
src/
  main/                 One-shot Node compatibility helper (config.cjs)
    tauri.ts            stdin JSON helper invoked by the Rust host
    app/                settings, workspaces, and helper state
    features/runtime/   CLI discovery and runtime resolution
    features/sessions/  reads and edits pi's session JSONL files
    features/           git, mcp, providers, trust, updates, workspace
    platform/           small host adapters shared by features
  renderer/src/
    app/                window shell, Tauri IPC bridge, Zustand store
    features/chat/      transcript, composer, reducer, and event folding
    features/sessions/  sidebar tree, previews, and session actions
    features/split/     side-by-side panes with independent live state
    features/           workspace, viewer, models, settings, dialogs, status, notices
    shared/{ui,lib}/    reusable widgets and pure helpers
    i18n/               English & Simplified Chinese message catalogue
  shared/protocol/      IPC contract and pi wire-protocol types
  shared/domain/        pure settings, content, error, and compaction helpers
```

- **Zero Injection & Zero Duplication** — PiDesk never injects hidden prompts or custom extensions into `pi`. Model calls, tools, permissions, context compaction, and queues remain entirely owned by `pi`.
- **Dormant Startup & Low Memory** — Cold launch displays local history immediately without spawning `pi`; focusing the composer wakes the agent asynchronously. On Linux/macOS/Windows, idle `pi` children can receive an optional async V8 GC hint (`PIDESK_IDLE_GC=0` disables it) and tool payloads >= 1 KiB are served on demand from a bounded temporary store.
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
