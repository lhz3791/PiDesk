# AGENTS.md

PiDesk (`pidesk-desktop`) is a Linux desktop client for the user's installed pi.
Pi owns agent behavior. PiDesk owns the React UI, desktop integration and process lifecycle.

## Pi integration principles

- **Pi First.** Use the user's pi as the sole agent runtime and respect its configured defaults.
- **RPC First.** Use official `pi --mode rpc` commands and events for live sessions.
  Keep saved history readable without starting pi.
- **Zero Injection.** Never inject PiDesk extensions, system prompts or hidden messages
  by default. Make behavior changes explicit and opt-in.
- **Zero Duplication.** Leave model calls, tools, permissions, context management,
  compaction, retries and message queues to pi.
- **User Owned.** Pi's settings, credentials, extensions, skills, MCP configuration and
  session files are authoritative. Keep desktop preferences separate.
- **Version Independent.** Detect capabilities at runtime. Avoid depending on a specific
  pi SDK release or private implementation details.
- **Graceful Degradation.** Hide or disable only the controls that need a missing capability.

When reviewing integration changes, check that users can resume a saved session in
the pi CLI with their existing configuration, extensions and history, without migration
or extra setup. Review auto-continue, project trust and session rewrites against these
principles before extending them.

## Workflow

- **Never kill or restart PiDesk.** Doing so can end the current conversation.
  If a restart is needed, finish verification and installation, tell the user and stop.
- **Verify every new feature across all supported kernels** (currently Pi, OpenCode
  and Codex). Run the same scenarios on each kernel and compare user-visible behavior.
  Cover live sessions and reopened history when relevant. Where capabilities differ,
  verify graceful degradation. Report which kernels were tested, any expected
  differences and any gaps in verification.
- Run `npm run verify` before claiming a code change works. It runs ESLint, Prettier,
  TypeScript and Vitest. For Rust or IPC changes, also run
  `cargo test --locked --manifest-path src-tauri/Cargo.toml`. On a clean checkout,
  build missing WebView and helper assets first with `npm run tauri:assets`.
- **Rebuild and reinstall after every code change.** The user runs the packaged deb
  under `/opt/PiDesk`. From the repository root, run

  ```bash
  npm run tauri:deb &&
    sudo dpkg -i "release/pidesk-desktop_$(node -p 'require("./src-tauri/tauri.conf.json").version')_$(dpkg --print-architecture).deb"
  ```

  Only install or publish the Tauri deb from this build. Documentation-only edits
  need no reinstall. Local installation does not publish a release.

## Architecture

- `src-tauri/src/` owns native services and live pi processes. Concurrent sessions
  use separate children. A session can start dormant, and an idle child can be
  reused within its workspace. Route session events by `sessionKey`, never by workspace alone.
- `src/main/tauri.ts` builds to `config.cjs`, a one-shot Node helper invoked by Rust.
  Keep live agent state in Rust. See [main feature rules](src/main/features/AGENTS.md).
- `src/renderer/src/app/` composes the window, Tauri bridge and Zustand store.
  See [renderer feature rules](src/renderer/src/features/AGENTS.md) for UI and state.
- `src/shared/domain/` holds pure logic. Keep `src/shared/` independent of the
  renderer and main. Never import main from the renderer.
- For desktop IPC changes, keep `src/shared/protocol/`, `src/renderer/src/app/bridge-tauri.ts`
  and the Rust handlers in `service.rs` and `actions.rs` aligned. Keep raw pi JSONL,
  private helper commands and runtime paths out of the WebView's control.
- Cross-feature imports go through `index.ts`. Renderer features may also import
  a pure `model.ts`. See `tests/architecture.test.ts` for the enforced boundaries.

## House style and tests

- Use strict TypeScript and handle missing lookup results. Explain non-obvious
  decisions in short English comments next to the relevant code.
- Aim for 200–300 lines per file, with a 500-line limit except for data such as
  types, translations and stylesheets. Extract focused helpers in oversized suites.
- Put user-facing strings in `src/renderer/src/i18n/messages.ts`. Define keys in
  `en` and translate them in `zh`, the default locale.
- Keep styles in `src/renderer/src/styles.css`. Preserve section banners and use
  CSS custom properties for colours. Every stylesheet change needs a regression
  guard in `tests/layout.test.ts`. Reuse the real CSS readers in `tests/helpers/layout.ts`.
- Vitest runs in Node without jsdom. Use `renderToStaticMarkup` for component
  assertions. Test native behavior in `src-tauri/src/` with Cargo.
- Keep expensive work out of streaming renders. Memoize transcript items and
  pass stable props so unchanged items can skip updates.

## Releasing

Publish only when requested. Release notes are mandatory and sourced from
`CHANGELOG.md` (add a `## [<version>] - YYYY-MM-DD` section using `###`
subheadings before bumping or tagging). Empty or placeholder notes fail both
locally and in CI. Set `version` and run the release script from the repository root:

```bash
npm run release:linux -- "${version:?Set version}"
```

Pass `--notes` or `--notes-file` only when intentionally overriding `CHANGELOG.md`.

- `scripts/release-notes.mjs` extracts and validates release notes from `CHANGELOG.md`
  and is enforced by `scripts/release-desktop.mjs`, `scripts/merge-release-assets.mjs`,
  and `.github/workflows/release.yml` (`prepare` fails fast before building).

- `scripts/release-desktop.mjs` updates version files, builds the Tauri deb and signs
  the manifest. For a GitHub Releases feed (`https://github.com/<owner>/<repo>/releases/latest/download/latest.json`),
  it publishes atomically via `gh` (draft release + upload all assets -> publish latest)
  and then verifies the public signature, version, size and SHA-256. For a custom SSH
  static host, set `PIDESK_DEPLOY_HOST` and `PIDESK_DEPLOY_DIR`.
- `.github/workflows/release.yml` builds and publishes Linux (`.deb`, `.rpm`, `pidesk-relay`)
  and Windows (`.exe`, `.msi`) on GitHub Actions whenever a matching `v*` tag is pushed
  (or via `workflow_dispatch`), signing `latest.json` with `PIDESK_UPDATE_PRIVATE_KEY`.
- `.github/workflows/release-macos.yml` runs asynchronously after `Release` and on a
  2-hour schedule to backfill macOS Apple Silicon + Intel (`.app.tar.gz`, `.dmg`)
  across `macos-26-intel` / `macos-26` / `macos-15` runner pools, merging them into the
  target release and re-signing `latest.json` via `scripts/merge-release-assets.mjs`.
- `--skip-build` reuses an existing deb for the selected version and architecture.
  `--skip-deploy` still updates version files and signs artifacts in `release/update/`.
- `src/shared/update-config.json` defines the update feed and public key (overridable
  via `PIDESK_UPDATE_ENDPOINT`).
- Back up the signing key and never commit it. The default path is
  `${XDG_CONFIG_HOME:-$HOME/.config}/pidesk/update-signing-key`, overridden by
  `PIDESK_UPDATE_PRIVATE_KEY`. Losing it requires distributing a build with a new public key.
- Devices running versions before 0.3.8 need one manual deb install to get the updater.

## Git and scratch work

- Keep `main` as the long-lived branch. Use an imperative English commit summary
  and a body explaining why.
- Keep scratch harnesses in `/tmp`. Stop only your own test processes by PID.
  Avoid `pkill -f`, which can match the invoking shell.
