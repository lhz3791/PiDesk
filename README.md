# PiDesk

PiDesk is an unofficial desktop client for the [pi](https://github.com/earendil-works/pi) coding agent,
built with Tauri/Rust, React and TypeScript for Linux, Windows, and macOS (Linux is the primary platform).

The app does not reimplement the agent. It spawns `pi --mode rpc` as a child process and speaks pi's
JSONL RPC protocol ([docs/rpc.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)),
so sessions, models, credentials, tools, extensions, skills and prompt templates are exactly the ones
your local `pi` already uses.

## Features

- **Projects as folders** — the rail is a tree: every open folder is a row, and its sessions are
  grouped by day underneath it. The folder row carries the activity (`2 running`,
  `done in background`) and starts a new task in that project as a split pane; expanding or folding a
  folder browses its conversations without moving the one on screen, and the fold survives a restart.
  Opening a session from another folder moves the main column there with its own project, and
  switching to a folder no longer closes the panes of the one being left.
- **Streaming transcript** — assistant text, thinking blocks, and inline tool chips with live output
  (bash/read/edit/write/…), rendered as markdown with syntax highlighting. The status bar reports the
  model's live throughput (tok/s) while a response is generating.
- **Tool inspection** — only the active block (the one the newest message ended with) is unfolded: a
  reasoning block opens in full, a tool call shows a bounded preview. Everything else folds to a
  one-line header and expands on click, so a long session stays readable.
- **Session control** — new session, resume from the sidebar, archive/restore, and compact context. On
  launch the workspace's most recently used session is reopened automatically, so the app comes back
  where you left off; a fresh session is started only when the workspace has none. Each
  session runs in its own pi process, so opening another session does not interrupt a response that
  is already streaming: background sessions keep running and are marked in the sidebar. A new session
  appears in the sidebar immediately, even before pi writes its file (pi only persists a session once
  it holds a real message). Only one untouched new session is kept: pressing the action again focuses
  that one instead of starting another process. Renaming lives where the session is: the row menu
  (⋯), the context menu, or double-clicking a title.
- **Split view** — show up to four sessions at once: the main column stays interactive, while up to
  three panes stream their own background processes beside it. A pane may belong to another project
  (the rail's task action starts one there, a row menu opens any session in a pane, and a dragged row
  carries its project), and its header names that project when it differs from the folder on screen.
  Drag a session row from the sidebar onto the chat column. The selected pane is marked with an accent ring; click anywhere in a pane to
  make it the main column, and close any pane — including the main one — from its header. The global
  session header disappears in split view, and its history/compact actions move into every
  pane's header; a background pane selects itself first, so the action always runs on the session
  whose header was clicked. Selecting a pane only moves the active flag: every cell keeps its place.
  Closing the main column promotes the next pane without rearranging the rest. Panes are read-only and
  scroll independently, so comparing two runs never changes which session you type into. Every pane's
  process is pinned, so a run keeps going in the background past the usual retirement grace.
- **Session cleanup** — a dedicated selection mode (header link or right-click → *Select…*) with
  click / Shift+click range selection. A single session can be removed from its row menu (⋯) or the
  context menu. Deletion happens immediately, with no confirmation dialog, and uses the OS trash when a
  `trash` CLI is available, so a mistake is recoverable from there; otherwise it falls back to a
  permanent unlink. The open session can be deleted too: the app first starts a fresh session (pi
  appends to the file it has open, so it must be closed first) and then removes it.
- **Model & thinking** — switch provider/model and reasoning level without leaving the app: click
  the model or thinking level in the status bar to open a picker, or press `Ctrl+P` to cycle the
  scoped models. When pi's `enabledModels` setting is configured, the model picker shows only those
  scoped models. These use pi's RPC API directly, so the app does not need to track pi's terminal
  command list.
- **Model usage** — the header's usage button opens what the session was billed, broken down by
  model (tokens and cost, with summary/tool usage grouped apart). pi's own statistics answer one
  total per session, so a conversation that switched models cannot say where the cost came from;
  the entries behind that total do name their model. A live session answers from memory, a stored
  one is parsed from its file, so background and archived sessions report the same way.
- **No slash-command interception** — whatever is typed in the composer is sent to pi as a prompt,
  including text starting with `/`. This keeps the app independent of future changes to pi's
  built-in commands.
- **Image input** — attach PNG/JPEG/GIF/WebP images from the clipboard (paste) or through the native
  file picker (paperclip button). Up to 8 images of 10 MB each per message; thumbnails can be removed
  before sending.
- **File references** — pick files through the paperclip button, or drag a row out of the Files or
  Git panel, and it lands in the composer as a chip showing its name. The message carries the absolute
  path, so pi reads the file with its own tools; up to 20 files per message.
- **Steering** — send a message while the agent is running; pi queues it as a steering message.
- **Jump to latest** — scrolling up to read older output floats a shortcut above the composer that
  returns to the newest message; it hides again at the bottom.
- **Automatic continuation** — when pi gives up retrying an upstream error, the app continues
  the unfinished turn with the user's own wording. The wait shows as a strip above the composer
  with a *stop auto-continue* action, and moving to a different session ends it instead of
  writing a hidden turn into the transcript.
- **Language & theme** — the interface ships in Chinese and English, with light and dark palettes
  (Chinese and light are the defaults). Both toggles sit in the header and are remembered across
  launches.
- **Extension UI** — pi extensions that ask `select` / `confirm` / `input` / `editor` questions get
  native dialogs; `notify`, `setStatus` and `setWidget` are surfaced in the UI.
- **Project trust, no prompt** — opening a workspace is taken as approval, so pi loads the folder's
  `.pi` resources without asking. The grant is scoped to the running process and is *not* written to
  pi's trust store, so the plain `pi` CLI still asks on its own terms. When a folder actually ships such
  resources, a dismissible notice says so; its actions can make the choice permanent for this app
  (remembered in `~/.pi/agent/trust.json`) or stop loading them.
- **MCP servers** — the settings menu lists the local agent's user-level `mcp.json` servers, with
  add/edit forms for stdio commands and HTTP endpoints, pi's tool exposure modes (`codemode`,
  `deferred`, `direct`, `hidden`) plus per-tool overrides, inline enable/disable switches and delete.
  The same dialog writes `~/.pi/agent/mcp.json` and preserves entry fields it does not edit, such as
  OAuth settings.

## Requirements

- Node.js 22.12+ on `PATH` or via nvm, required at runtime as well.
- A working `pi` install: `npm i -g @earendil-works/pi-coding-agent`.
- Credentials/models configured for pi (`pi auth`, `~/.pi/agent/settings.json`).

## Getting started

The Linux host also needs stable Rust/Cargo, WebKitGTK 4.1 and GTK 3 development packages,
Linux 5.6+ (`openat2`), and `xdg-open`, `notify-send` and `xclip` for desktop integration.
The deb upgrades the existing `pidesk-desktop` package in place.

```bash
npm install
npm run tauri:dev     # build and launch the debug shell (no dev server)
npm run tauri:build   # build the WebView assets, compatibility tool and Rust debug binary
npm run tauri:deb     # build the Debian/Ubuntu .deb package
npm run tauri:rpm     # build the Fedora/RHEL/openSUSE .rpm package (requires rpmbuild)
cargo test --locked --manifest-path src-tauri/Cargo.toml
sudo dpkg -i release/pidesk-desktop_0.3.11_amd64.deb
# or on RPM-based distros:
sudo rpm -Uvh release/pidesk-desktop-0.3.11-1.x86_64.rpm
```

### Windows & macOS

Linux remains the primary platform. Windows 10/11 (x64) and macOS 12+ (Apple Silicon / Intel) are supported with feature parity via conditional compilation in the Tauri host (WebView2/WKWebView, process-tree isolation, native file dialogs, clipboard, notifications, OS trash, idle V8 GC, and signed in-app updates).

**Windows prerequisites**: Node.js 22.12+, `pi` installed globally (`npm i -g @earendil-works/pi-coding-agent`), stable Rust (`x86_64-pc-windows-msvc`) with Visual Studio C++ Build Tools, and Microsoft Edge WebView2 Runtime (preinstalled on Windows 11).

```powershell
npm install
npm run tauri:dev            # debug build & launch
npm run tauri:build          # build WebView assets, helper and debug binary
npm run tauri:win:installer  # build NSIS (.exe) and MSI (.msi) installers via src-tauri/tauri.windows.conf.json
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

**macOS prerequisites**: Node.js 22.12+, `pi` installed globally, stable Rust (`aarch64-apple-darwin` or `x86_64-apple-darwin`), and Xcode Command Line Tools.

```bash
npm install
npm run tauri:dev            # debug build & launch
npm run tauri:mac:installer  # build PiDesk.app and .dmg via src-tauri/tauri.macos.conf.json
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

To include `.rpm`, Windows NSIS, or macOS `.app.tar.gz` artifacts in a signed multi-platform update release alongside the Linux `.deb`, pass `--rpm`, `--win-installer`, and/or `--mac-app` / `--mac-tar` to `scripts/release-desktop.mjs` (or place them under `release/`).

Rust hosts the React app, manages pi RPC children over private pipes, indexes session
summaries, streams stored transcripts one JSONL entry at a time, and handles files
and Git. WebKit uses a single-document cache policy. Tool payloads
from 1 KiB are eligible for on-demand display from a bounded temporary file;
provider signatures and diagnostics stay in pi's original history, not in the
display copy. After 30 seconds hidden, the window releases derived render caches
and reloadable background views. After an opaque page loads, GTK skips painting
its background behind WebKit. Set `PIDESK_GTK_BACKGROUND=1` before launch to
restore the platform background. PiDesk uses a steady input cursor to
avoid idle repaints. `PIDESK_CURSOR_BLINK=1` restores GTK's own caret preference
for text inputs.

A cold launch reserves a blank draft without running pi, even for a version
check. The sidebar reads local history; the version comes from the installed
package manifest. Focusing the message box starts pi asynchronously, so you can
type while it loads. Opening a session explicitly can start its own agent.
Interrupted work resumes after the first session becomes ready. Reattaching to
a running host does not replace or suspend its agents.

There is no persistent Node desktop service or `node-pty` binding. The host uses a
4 MiB V8 semi-space for pi unless `NODE_OPTIONS` already sets a heap size. This
adjusts the young generation, not the total heap or any tools pi launches.
After 60 seconds of quiet following activation or a settled turn, the host checks
pi's state. If the foreground session is idle with no pending work, a private
socket can request one asynchronous V8 collection. This does not terminate or
restart pi. Set `PIDESK_IDLE_GC=0` before launch to disable the optional idle collector.
Node still runs pi itself and a one-shot helper for
settings, workspace/trust checks, provider and MCP configuration, some session operations,
updates and quick commits. Keep `config.cjs` and `idle.cjs` in
`src-tauri/target/debug/tools/` alongside the debug build. The paperclip uses the native desktop file chooser (preferably through
`xdg-desktop-portal` and the matching GNOME/KDE backend). It attaches images and references
other selected files by path. Set `GTK_USE_PORTAL=0` before launch to prefer GTK's built-in
dialog. This is a local client without SSH credential storage or phone access.
Use the paperclip for absolute file paths rather than dropping files. On first launch
Tauri imports local workspaces and UI preferences from the older desktop profile into
`$XDG_CONFIG_HOME/dev.pidesk.desktop` (normally `~/.config/dev.pidesk.desktop`), leaving
the old profile, network credentials and recovery journal intact.

## Finding the pi CLI

The host resolves the CLI in this order and shows the result in the status bar:

1. `PIDESK_CLI` (or a `piCliPath` setting) pointing at `dist/cli.js`
2. a CLI bundled under `resources/pi-cli/cli.js` in a packaged app
3. `node_modules/@earendil-works/pi-coding-agent` in or above the workspace
4. a `pi` executable on `PATH` (including pi's managed launcher)
5. the newest release under `~/.pi/agent/install/releases/`

If none is found the UI shows the exact command to install pi.

## Architecture

```
src-tauri/              Cross-platform Tauri/Rust host, pi RPC children and native services
src/
  main/                 Tauri one-shot Node compatibility helper (`config.cjs`)
    tauri.ts            stdin JSON helper invoked by the Rust host
    app/                settings, workspaces, and helper state
    features/runtime/   CLI discovery and runtime resolution
    features/sessions/  reads and edits pi's session JSONL files
    features/           git, mcp, providers, trust, updates, workspace, each with index.ts
    platform/           small host adapters shared by features
  renderer/src/
    app/                composition root: window shell, zustand store, settings
    features/chat/      transcript, composer, reducer and event folding
    features/sessions/  sidebar, previews and session actions
    features/split/     side-by-side panes, each with its own background session view
    features/           workspace, viewer, models, settings, dialogs, status, notices
    shared/{ui,lib}/    reusable widgets and pure helpers
    i18n/               message catalogue (en defines the keys, zh is checked against it)
  shared/protocol/      IPC contract and pi wire-protocol types
  shared/domain/        pure settings, content, error and compaction helpers
```

Design notes:

- The renderer never imports pi. All protocol types used by the UI are mirrored in `src/shared/protocol/types.ts`,
  and IPC payloads are structured-clone friendly.
- Streaming is delta-only in pi's wire protocol, so the UI buffers deltas per content block and replaces
  them with the authoritative message from `message_end`.
- The user's prompt is inserted optimistically and reconciled when pi echoes the `user` message back.
- `agent_settled` (not `agent_end`) drives "the run is finished", because retries, compaction recovery
  and queued work can follow `agent_end`.
- A session file that lost its leading `session` header (pi rejects these with "not a valid pi
  session") is repaired once, on open, by prepending the header while preserving every entry.
- Session deletion is validated in the main process: only `.jsonl` files directly inside pi's session
  root can be removed, and failures are reported per path so one bad file does not abort a batch. The
  main process still refuses the file pi has open — the renderer closes it first, which keeps the
  operation safe if a delete request ever arrives while the agent is appended to.
- The sidebar has no persistent checkboxes. Selection is an explicit mode so the resting list stays a
  list. Deletion is immediate: it targets the OS trash first, so undo is the file manager's job rather
  than a modal's.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | Send prompt (steers when a run is active) |
| `Shift+Enter` | Newline |
| `Esc` | Abort the current run |
| `Cmd/Ctrl+N` | New session |
| `Cmd/Ctrl+O` | Choose workspace folder |
| `Cmd/Ctrl+F` | Search inside the current transcript |
| `Cmd/Ctrl+P` | Cycle scoped models |
| `Cmd/Ctrl+1..9` | Jump to an open workspace folder |
| `Cmd/Ctrl+S` | Save the open file in edit mode |
| `Cmd/Ctrl+Shift+Backspace` | Delete the selected sessions |
| `Cmd/Ctrl+A` | Select all sessions (in selection mode) |
| `Delete` / `Backspace` | Delete the selection |
| `Esc` | Leave selection mode / close a menu or dialog |

## Security notes

pi executes commands and edits files with your user's permissions. This app adds no sandbox around it.
Project trust is not a sandbox: it only decides whether pi loads a folder's `.pi` resources, and
`AGENTS.md` / `CLAUDE.md` load regardless. Because opening a workspace auto-approves those resources,
review a repository's `.pi` directory before opening it here — extensions run in-process with your
permissions. See pi's
[security documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md).

## Status

Early-stage local desktop client, but the conversation workflow is complete: transcript and tool
inspection, the steering/follow-up queue, forking and reverting messages, the session tree, image
and file attachments, split panes, file/Git panels, provider/MCP settings, and signed in-app updates
across Linux, Windows, and macOS. Expect small changes as pi's RPC protocol evolves.

## License

MIT. Not affiliated with the pi project.
