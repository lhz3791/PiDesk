//! Explicit allowlist and sessionKey-targeted remote RPC adapter.
//! Keeps desktop-only, destructive, and credential-mutating calls unreachable
//! from remote mobile clients while letting the reused desktop renderer run.
use super::Service;
use crate::{files, git, string};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::path::Path;

mod download;
mod upload;

pub(crate) use upload::UploadStore;

const HISTORY_CHUNK_SIZE: usize = 512 * 1024;

const REMOTE_ALLOWED_CHANNELS: &[&str] = &[
    "pi:get-bootstrap",
    "pi:get-ui-settings",
    "pi:get-project-trust",
    "pi:list-workspaces",
    "pi:open-workspaces",
    "pi:workspace-add",
    "pi:workspace-close",
    "pi:workspace-reorder",
    "pi:start",
    "pi:switch-session",
    "pi:new-session",
    "pi:open-background",
    "pi:wake",
    "pi:restart-agent",
    "pi:resume-interrupted",
    "pi:retain-sessions",
    "pi:list-sessions",
    "pi:list-archived-sessions",
    "pi:session-messages",
    "pi:session-tree",
    "pi:session-usage",
    "pi:live-sessions",
    "pi:live-session",
    "pi:get-state",
    "pi:get-messages",
    "pi:get-messages-page",
    "pi:get-stats",
    "pi:rename-session",
    "pi:archive-sessions",
    "pi:restore-sessions",
    "pi:prompt",
    "pi:steer",
    "pi:follow-up",
    "pi:clear-queue",
    "pi:abort",
    "pi:get-models",
    "pi:get-model-favorites",
    "pi:set-model-favorite",
    "pi:set-model",
    "pi:cycle-model",
    "pi:get-thinking-levels",
    "pi:set-thinking-level",
    "pi:cycle-thinking-level",
    "pi:set-config-option",
    "pi:compact",
    "pi:get-fork-messages",
    "pi:fork",
    "pi:revert",
    "pi:list-harnesses",
    "pi:skills-list",
    "pi:skills-read",
    "pi:files-list",
    "pi:files-search",
    "pi:files-preview",
    "pi:files-save",
    "pi:git-status",
    "pi:git-diff",
    "pi:git-log",
    "pi:git-show",
    "pi:git-commit-files",
    "pi:git-branches",
    "pi:git-checkout",
    "pi:git-commit",
    "pi:git-push",
    "pi:git-stage",
    "pi:git-unstage",
    "pi:git-discard",
    "remote:open-session",
    "remote:new-session",
    "remote:history-content",
    "remote:download-chunk",
    "remote:preview-chunk",
    "remote:upload-chunk",
    "remote:release-session",
];

fn is_allowed(channel: &str) -> bool {
    REMOTE_ALLOWED_CHANNELS.contains(&channel)
}

impl Service {
    pub(crate) fn remote_bootstrap(&self) -> Result<Value> {
        let mut v = self.bootstrap(false)?;
        if let Some(obj) = v.as_object_mut() {
            // Strip desktop-local runtime executable paths and desktop activeView
            // so the mobile shell starts cleanly without taking over desktop focus.
            obj.remove("runtime");
            obj.remove("activeView");
        }
        Ok(v)
    }

    pub fn call_remote(
        &self,
        conn_id: &str,
        channel: &str,
        args: &Value,
        session_key: Option<&str>,
    ) -> Result<Value> {
        ensure!(args.is_array(), "Invalid arguments");
        ensure!(
            is_allowed(channel),
            "Operation not allowed over remote access"
        );
        match channel {
            "remote:open-session" => self.remote_open_session(conn_id, args),
            "remote:new-session" => self.remote_new_session(conn_id, args),
            "remote:download-chunk" => {
                let roots = self.roots.lock().unwrap().clone();
                download::chunk(&roots, args)
            }
            "remote:preview-chunk" => {
                let offset = args[2].as_u64().context("Invalid preview offset")?;
                files::preview_chunk(Path::new(&self.root(&args[0])?), string(&args[1])?, offset)
            }
            "remote:upload-chunk" => self.remote_uploads.push_chunk(conn_id, args),
            "remote:history-content" => self.remote_history_content(args),
            "remote:release-session" => {
                if let Some(key) = args[0].as_str() {
                    self.agents.unpin_remote(conn_id, key);
                } else {
                    self.agents.release_remote(conn_id);
                }
                Ok(Value::Null)
            }
            "pi:get-bootstrap" => self.remote_bootstrap(),
            "pi:get-ui-settings" => Ok(crate::settings::get_ui_settings(&self.profile)),
            "pi:get-project-trust" => Ok(crate::settings::get_project_trust(&self.root(&args[0])?)),
            "pi:open-workspaces"
            | "pi:workspace-add"
            | "pi:workspace-close"
            | "pi:workspace-reorder" => self.workspaces(channel, args),
            "pi:list-workspaces" => Ok(crate::settings::list_recent_workspaces(&self.profile)),
            "pi:start" | "pi:switch-session" | "pi:new-session" | "pi:open-background" => {
                self.open_for_remote(conn_id, channel, args)
            }
            "pi:retain-sessions" => {
                self.agents.retain_remote(conn_id, &args[0], session_key);
                Ok(Value::Null)
            }
            "pi:wake" => {
                if let Some(agent) = session_key.and_then(|k| self.agents.resolve_target(Some(k)).ok()) {
                    if !agent.has_backend() && self.agents.start(&agent).is_ok() {
                        return Ok(json!(true));
                    }
                    return Ok(json!(false));
                }
                Ok(json!(self.agents.wake()?))
            }
            "pi:restart-agent" => self.agents.restart_agent(string(&args[0])?),
            "pi:resume-interrupted" => Ok(Value::Null),
            "pi:list-sessions" => Ok(self.list_all_sessions(&self.root(&args[0])?)),
            "pi:list-archived-sessions" => {
                Ok(self.agents.sessions.list(&self.root(&args[0])?, true))
            }
            "pi:session-messages" => self.preview_messages(string(&args[0])?),
            "pi:session-tree" | "pi:session-usage" => {
                if let Some(path) = args[0].as_str() {
                    let parsed = crate::harness::SessionRef::parse(path)?;
                    if parsed.harness == crate::harness::HarnessId::Pi {
                        self.agents.sessions.check(&parsed.native_id, None)?;
                    }
                }
                self.agents.action_for(channel, args, session_key)
            }
            "pi:list-harnesses" => self.list_harnesses(),
            "pi:skills-list" | "pi:skills-read" => self.skills(channel, args),
            "pi:rename-session" => {
                if let Some(path) = args[0].as_str() {
                    let parsed = crate::harness::SessionRef::parse(path)?;
                    if parsed.harness == crate::harness::HarnessId::Pi {
                        self.agents.sessions.check(&parsed.native_id, None)?;
                    }
                }
                self.agents.action_for(channel, args, session_key)
            }
            "pi:prompt" | "pi:steer" | "pi:follow-up" => {
                let resolved = self
                    .remote_uploads
                    .resolve_prompt_args(conn_id, channel, args)?;
                self.agents.action_for(channel, &resolved, session_key)
            }
            name if name.starts_with("pi:files-") => {
                files::call(channel, Path::new(&self.root(&args[0])?), args)
            }
            name if name.starts_with("pi:git-") => {
                git::call(channel, Path::new(&self.root(&args[0])?), args)
            }
            _ => self.agents.action_for(channel, args, session_key),
        }
    }

    pub fn send_remote(&self, channel: &str, args: &Value) -> Result<()> {
        ensure!(args.is_array(), "Invalid arguments");
        ensure!(
            channel == "pi:extension-ui-response",
            "Operation not allowed over remote access"
        );
        self.agents.reply_dialog(args[0].clone())
    }

    pub fn on_remote_disconnect(&self, conn_id: &str) {
        self.events.remove_remote_sink(conn_id);
        self.remote_uploads.clear_connection(conn_id);
        self.agents.release_remote(conn_id);
    }

    /// Always opens sessions with `background = true` on remote so the mobile
    /// renderer never steals focus from the desktop window's active session.
    fn open_for_remote(&self, conn_id: &str, channel: &str, args: &Value) -> Result<Value> {
        let (dir, mut opts) = match channel {
            "pi:start" => (&args[0]["cwd"], args[0].clone()),
            "pi:new-session" => {
                let mut o = json!({});
                if let Some(harness) = args[1].as_str() {
                    o["harnessId"] = json!(harness);
                }
                (&args[0], o)
            }
            _ => (
                &args[1],
                json!({"sessionPath": string(&args[0])?, "hasTranscript": args[2] == true}),
            ),
        };
        // Skip dormant preview on mobile so sessions boot straight to ready.
        if let Some(obj) = opts.as_object_mut() {
            obj.remove("defer");
        }
        let cwd = self.root(dir)?;
        let _opening = self.listings.opening();
        let mut reply = self.agents.open(&cwd, &opts, true)?;
        if let Some(key) = reply["sessionKey"].as_str() {
            self.agents.pin_remote(conn_id, key);
            if reply["status"] == "ready" && opts["sessionPath"].is_string() {
                let key = key.to_owned();
                return self.agents.read_view(&key, |agent| {
                    self.agents.attach_open_view(
                        agent,
                        &mut reply,
                        opts["hasTranscript"] != true,
                    )?;
                    Ok(reply)
                });
            }
        }
        Ok(reply)
    }

    fn remote_open_session(&self, conn_id: &str, args: &Value) -> Result<Value> {
        let session_path = string(&args[0])?;
        let cwd = args[1].clone();
        self.open_for_remote(conn_id, "pi:switch-session", &json!([session_path, cwd, false]))
    }

    fn remote_new_session(&self, conn_id: &str, args: &Value) -> Result<Value> {
        self.open_for_remote(conn_id, "pi:new-session", args)
    }

    fn remote_history_content(&self, args: &Value) -> Result<Value> {
        let key = string(&args[0])?;
        ensure!(key.len() == 43, "Invalid history key");
        let bytes = self
            .events
            .history
            .get(key)
            .context("History content unavailable")?;
        history_content_reply(key, &bytes, args.get(1).and_then(Value::as_u64))
    }
}

fn history_content_reply(key: &str, bytes: &[u8], raw_offset: Option<u64>) -> Result<Value> {
    if let Some(raw_offset) = raw_offset {
        let offset = usize::try_from(raw_offset).context("Invalid history offset")?;
        ensure!(offset <= bytes.len(), "Invalid history offset");
        let end = offset.saturating_add(HISTORY_CHUNK_SIZE).min(bytes.len());
        return Ok(json!({
            "key": key,
            "encoding": "base64",
            "size": bytes.len(),
            "offset": offset,
            "data": STANDARD.encode(&bytes[offset..end]),
        }));
    }
    Ok(json!({
        "key": key,
        "encoding": "base64",
        "size": bytes.len(),
        "data": STANDARD.encode(bytes),
    }))
}

#[cfg(test)]
mod tests {
    use super::{history_content_reply, is_allowed, HISTORY_CHUNK_SIZE};
    use base64::{engine::general_purpose::STANDARD, Engine};

    #[test]
    fn history_content_supports_legacy_full_and_chunked_reads() {
        let mut payload = vec![b'a'; HISTORY_CHUNK_SIZE];
        payload.extend_from_slice(b"tail");
        let full = history_content_reply("k", &payload, None).unwrap();
        assert_eq!(full["size"], payload.len());
        assert_eq!(STANDARD.decode(full["data"].as_str().unwrap()).unwrap(), payload);

        let p1 = history_content_reply("k", &payload, Some(0)).unwrap();
        let mut assembled = STANDARD.decode(p1["data"].as_str().unwrap()).unwrap();
        assert_eq!(assembled.len(), HISTORY_CHUNK_SIZE);
        let p2 = history_content_reply("k", &payload, Some(assembled.len() as u64)).unwrap();
        assembled.extend(STANDARD.decode(p2["data"].as_str().unwrap()).unwrap());
        assert_eq!(assembled, payload);
        assert!(history_content_reply("k", &payload, Some(payload.len() as u64 + 1)).is_err());
    }

    #[test]
    fn allowlist_permits_renderer_ops_and_blocks_desktop_or_admin_ops() {
        for allowed in [
            "pi:get-bootstrap",
            "pi:get-ui-settings",
            "pi:start",
            "pi:switch-session",
            "pi:new-session",
            "pi:retain-sessions",
            "pi:list-sessions",
            "pi:prompt",
            "pi:abort",
            "pi:git-diff",
            "pi:git-commit",
            "pi:git-push",
            "pi:git-stage",
            "pi:git-unstage",
            "pi:git-discard",
            "pi:skills-list",
            "pi:skills-read",
            "pi:session-tree",
            "pi:session-usage",
            "remote:open-session",
            "remote:new-session",
            "remote:history-content",
            "remote:download-chunk",
            "remote:preview-chunk",
            "remote:upload-chunk",
        ] {
            assert!(is_allowed(allowed), "{allowed} should be allowed");
        }
        for blocked in [
            "pi:browse-workspace",
            "pi:open-path",
            "pi:kernel-open-config-folder",
            "pi:html-preview",
            "app:copy-text",
            "pi:app-update-check",
            "pi:app-update-install",
            "pi:app-update-restart",
            "pi:kernel-add",
            "pi:kernel-check",
            "pi:kernel-install",
            "pi:mcp-list",
            "pi:mcp-save",
            "pi:model-provider-save",
            "pi:set-project-trust",
            "pi:delete-sessions",
            "pi:skills-delete",
            "pi:remote-configure",
            "pi:remote-pair-create",
            "pi:remote-device-revoke",
        ] {
            assert!(!is_allowed(blocked), "{blocked} must be blocked");
        }
    }
}

#[cfg(all(test, unix))]
mod live_tests;
