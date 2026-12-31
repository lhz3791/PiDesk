//! Grok Build CLI (`grok agent stdio`) ACP extensions: compaction, session
//! rename/delete, and per-session permission modes (`ask`, `auto`, `always-approve`).
use super::{extract_config_options, initialize, AcpBackend, AcpProjector, BridgeItem};
use crate::{
    acp_project::{extract_model_metadata, merge_config_options},
    acp_rpc::AcpRpc,
    harness::{spawn_spec, HarnessId},
    process_tree::ProcessTree,
};
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};
use std::{
    path::Path,
    process::Stdio,
    sync::atomic::Ordering::SeqCst,
    thread,
    time::{Duration, Instant},
};

pub const PERMISSION_OPTION: &str = "permissionMode";

const COMPACT_TIMEOUT: Duration = Duration::from_secs(120);
const RENAME_TIMEOUT: Duration = Duration::from_secs(10);
const DELETE_TIMEOUT: Duration = Duration::from_secs(10);

fn valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn permission_option(current: &str) -> Value {
    json!({
        "id": PERMISSION_OPTION,
        "category": "other",
        "name": "Approval",
        "currentValue": current,
        "options": [
            {"value": "ask", "name": "Ask"},
            {"value": "auto", "name": "Auto"},
            {"value": "always-approve", "name": "Always allow"},
        ],
    })
}

pub fn permission_meta(value: &str) -> Result<Value> {
    match value {
        "ask" => Ok(json!({"yoloMode": false, "autoMode": false})),
        "auto" => Ok(json!({"yoloMode": false, "autoMode": true})),
        "always-approve" => Ok(json!({"yoloMode": true, "autoMode": false})),
        _ => bail!("Unsupported Grok permission mode: {value}"),
    }
}

/// Reloads the active idle Grok session with updated `_meta` permission flags.
pub(super) fn set_permission_mode(backend: &AcpBackend, value: &str) -> Result<Value> {
    ensure!(!backend.rpc.ended(), "ACP process is not running");
    ensure!(!backend.streaming.load(SeqCst), "ACP turn is still running");
    let meta = permission_meta(value)?;
    let sid = backend.session_id();
    let prev = {
        let mut guard = backend.projector.lock().unwrap();
        let mut fresh = AcpProjector::new(HarnessId::Grok);
        fresh.replaying = true;
        fresh.model_meta = guard.model_meta.clone();
        std::mem::replace(&mut *guard, fresh)
    };
    let loaded = backend.rpc.request(
        "session/load",
        json!({
            "sessionId": sid,
            "cwd": backend.cwd,
            "mcpServers": [],
            "_meta": meta,
        }),
        Some(super::SESSION_TIMEOUT),
    );
    backend.rpc.flush_updates();
    let result = match loaded {
        Ok(res) => res,
        Err(err) => {
            *backend.projector.lock().unwrap() = prev;
            return Err(err);
        }
    };
    let next_options = {
        let mut p = backend.projector.lock().unwrap();
        p.finish_replay();
        let extracted = extract_config_options(&result);
        p.config_options = merge_config_options(&prev.config_options, extracted);
        let meta_map = extract_model_metadata(&result);
        if !meta_map.is_empty() {
            p.model_meta.extend(meta_map);
        }
        p.sync_model_context_window();
        p.session_permissions = Some(permission_option(value));
        if p.session_name.is_none() {
            p.session_name = prev.session_name;
        }
        if p.first_message.is_empty() {
            p.first_message = prev.first_message;
        }
        p.visible_options()
    };
    let _ = backend.event_tx.send(BridgeItem::Event(json!({
        "type": "config_options_changed",
        "configOptions": next_options,
    })));
    Ok(next_options)
}

pub(super) fn set_mode(backend: &AcpBackend, value: &str) -> Result<Value> {
    backend.rpc.request(
        "session/set_mode",
        json!({"sessionId": backend.session_id(), "modeId": value}),
        Some(super::CONFIG_TIMEOUT),
    )?;
    let mut opts = backend.projector.lock().unwrap().config_options.clone();
    if let Some(arr) = opts.as_array_mut() {
        for opt in arr.iter_mut() {
            if opt["id"] == "mode" || opt["category"] == "mode" {
                opt["currentValue"] = Value::String(value.to_owned());
            }
        }
    }
    Ok(opts)
}

pub(super) fn compact(rpc: &AcpRpc, session_id: &str) -> Result<Value> {
    ensure!(!rpc.ended(), "ACP process is not running");
    rpc.request(
        "_x.ai/compact_conversation",
        json!({"sessionId": session_id}),
        Some(COMPACT_TIMEOUT),
    )?;
    Ok(json!({"ok": true}))
}

pub(super) fn rename(rpc: &AcpRpc, session_id: &str, name: &str) -> Result<()> {
    rename_with_timeout(rpc, session_id, name, RENAME_TIMEOUT)
}

fn rename_with_timeout(
    rpc: &AcpRpc,
    session_id: &str,
    name: &str,
    timeout: Duration,
) -> Result<()> {
    ensure!(!rpc.ended(), "ACP process is not running");
    rpc.request(
        "_x.ai/session/rename",
        json!({"sessionId": session_id, "title": name}),
        Some(timeout),
    )?;
    Ok(())
}

/// Best-effort rename of an inactive Grok Build session via a short-lived ACP child.
pub fn rename_remote_session(
    executable: &Path,
    cwd: &str,
    session_id: &str,
    name: &str,
) -> Result<()> {
    ensure!(valid_session_id(session_id), "Invalid Grok session id");
    let (program, args) = spawn_spec(HarnessId::Grok, executable)?;
    let (rpc, rx) = AcpRpc::spawn(&program, &args, Path::new(cwd))?;
    thread::spawn(move || for _ in rx {});
    initialize(&rpc, super::INIT_TIMEOUT)?;
    let result = rename_with_timeout(&rpc, session_id, name, super::INIT_TIMEOUT);
    rpc.stop();
    result
}

/// Permanently deletes a Grok Build session via `grok sessions delete <id>`.
pub fn delete_remote_session(executable: &Path, cwd: &str, session_id: &str) -> Result<()> {
    ensure!(valid_session_id(session_id), "Invalid Grok session id");
    let mut cmd = crate::child(executable);
    cmd.current_dir(cwd)
        .args(["sessions", "delete", session_id])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    ProcessTree::prepare(&mut cmd);
    let mut child = cmd.spawn()?;
    let tree = ProcessTree::attach(&child);
    let deadline = Instant::now() + DELETE_TIMEOUT;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let snapshot = tree.snapshot(&child);
            tree.force_kill(&mut child, &snapshot);
            let _ = child.wait();
            bail!("Grok session delete timed out");
        }
        thread::sleep(Duration::from_millis(20));
    };
    tree.cleanup_after_exit();
    ensure!(status.success(), "Grok session delete failed ({status})");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_permission_modes_and_session_ids() {
        assert_eq!(
            permission_meta("ask").unwrap(),
            json!({"yoloMode": false, "autoMode": false})
        );
        assert_eq!(
            permission_meta("auto").unwrap(),
            json!({"yoloMode": false, "autoMode": true})
        );
        assert_eq!(
            permission_meta("always-approve").unwrap(),
            json!({"yoloMode": true, "autoMode": false})
        );
        assert!(permission_meta("invalid").is_err());

        assert!(valid_session_id("9bafdbaf-ad6a-4b4e-a9be-2824259174d1"));
        assert!(!valid_session_id(""));
        assert!(!valid_session_id("../escape"));
        assert!(!valid_session_id("bad id"));
    }

    #[test]
    #[ignore = "requires local grok, opencode, codex, and pi CLIs"]
    fn live_grok_and_kernels_consistency() -> Result<()> {
        use crate::{
            acp_backend::{sync_remote_sessions, AcpBackend},
            backend::SessionBackend,
            codex_backend::CodexBackend,
            harness::{probe_one, HarnessId},
            rpc::Incoming,
            session_index::SessionIndex,
        };
        use std::sync::Arc;

        let dir = tempfile::tempdir()?;
        let cwd = dir.path().to_str().unwrap();
        let index = Arc::new(SessionIndex::load(dir.path().join("acp-sessions.json")));

        // 1. Grok Build live session: spawn from a short-lived worker thread (like Tokio
        // spawn_blocking) to verify PR_SET_PDEATHSIG survives caller thread exit, then
        // exercise options, mode/effort/fast/permissions, prompt, stats, rename, reload, delete.
        let grok_probe = probe_one(HarnessId::Grok, None);
        ensure!(grok_probe.available, "grok CLI unavailable");
        let grok_exe = grok_probe.executable.unwrap();
        let (backend, rx) = {
            let exe = grok_exe.clone();
            let cwd_owned = cwd.to_owned();
            let idx = index.clone();
            thread::spawn(move || {
                AcpBackend::spawn(HarnessId::Grok, &exe, &cwd_owned, None, idx, None)
            })
            .join()
            .unwrap()?
        };
        // Wait past Grok's SIGTERM shutdown window to ensure the exited caller thread
        // did not trigger PR_SET_PDEATHSIG.
        thread::sleep(Duration::from_secs(2));
        assert!(!backend.ended(), "Grok exited after spawning thread returned");
        let sid = backend.session_id();
        let state = backend.state()?;
        let models = backend.get_models()?;
        assert!(!models.as_array().unwrap().is_empty());
        assert!(models[0]["contextWindow"].as_u64().unwrap_or(0) > 0);
        let opts = state["configOptions"].as_array().unwrap();
        assert!(opts.iter().any(|o| o["id"] == "mode"));
        assert!(opts.iter().any(|o| o["id"] == "permissionMode"));
        assert!(opts.iter().any(|o| o["id"] == "reasoning_effort"));

        // Switch mode, effort, fast mode, and permission mode
        let after_mode = backend.set_config_option("mode", "plan")?;
        assert!(after_mode
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["id"] == "mode" && o["currentValue"] == "plan"));
        backend.set_config_option("mode", "default")?;
        let after_perm = backend.set_config_option(PERMISSION_OPTION, "auto")?;
        assert!(after_perm
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["id"] == PERMISSION_OPTION && o["currentValue"] == "auto"));
        assert!(after_perm.as_array().unwrap().iter().any(|o| o["id"] == "mode"));

        // Live prompt + streaming + stats + context window
        backend.prompt(json!({"message": "Reply with exactly OK and do not use tools."}))?;
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut saw_text = false;
        let mut saw_stats = false;
        let mut saw_settled = false;
        while Instant::now() < deadline && !saw_settled {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(Incoming::Batch(evs)) => {
                    for ev in evs {
                        if ev["type"] == "message_update"
                            && ev["assistantMessageEvent"]["type"] == "text_delta"
                        {
                            saw_text = true;
                        }
                        if ev["type"] == "session_stats" {
                            saw_stats = true;
                        }
                        if ev["type"] == "agent_settled" {
                            saw_settled = true;
                        }
                    }
                }
                Ok(Incoming::Closed) => break,
                _ => {}
            }
        }
        assert!(saw_text && saw_stats && saw_settled);
        let stats = backend.get_stats()?;
        assert!(stats["tokens"]["total"].as_u64().unwrap_or(0) > 0);
        assert!(stats["contextUsage"]["contextWindow"].as_u64().unwrap_or(0) > 0);

        // Live rename + compact
        backend.rename_remote("Grok Consistency Test")?;
        assert_eq!(backend.compact(None)?["ok"], true);
        backend.stop();

        // Sync remote sessions and reopen saved history
        let synced = sync_remote_sessions(HarnessId::Grok, &grok_exe, cwd, &index, None)?;
        assert!(synced);
        let listed = index.list(cwd);
        assert!(listed.iter().any(|r| r["id"] == sid && r["name"] == "Grok Consistency Test"));

        let (reopened, _rx2) = AcpBackend::spawn(
            HarnessId::Grok,
            &grok_exe,
            cwd,
            Some(&sid),
            index.clone(),
            None,
        )?;
        let replayed = reopened.get_messages()?;
        assert!(replayed["messages"].as_array().unwrap().len() >= 2);
        reopened.delete_remote()?;
        reopened.stop();

        // 2. OpenCode live probe: open blank session, read state/models/configOptions
        let oc_probe = probe_one(HarnessId::OpenCode, None);
        ensure!(oc_probe.available, "opencode CLI unavailable");
        let (oc, _oc_rx) = AcpBackend::spawn(
            HarnessId::OpenCode,
            oc_probe.executable.as_deref().unwrap(),
            cwd,
            None,
            index.clone(),
            None,
        )?;
        assert!(!oc.get_models()?.as_array().unwrap().is_empty());
        assert!(oc.state()?["configOptions"].is_array());
        oc.stop();

        // 3. Codex live probe: open blank session, read state/models/configOptions
        let cx_probe = probe_one(HarnessId::Codex, None);
        ensure!(cx_probe.available, "codex CLI unavailable");
        let (cx, _cx_rx) = CodexBackend::spawn(
            cx_probe.executable.as_deref().unwrap(),
            cwd,
            None,
            index.clone(),
        )?;
        assert!(!cx.get_models()?.as_array().unwrap().is_empty());
        assert!(cx.state()?["configOptions"].is_array());
        cx.stop();

        Ok(())
    }
}
