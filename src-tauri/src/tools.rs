//! Compatibility code is invoked like a CLI, not a second application server.
//! No script paths, private verbs or runtime objects come from the WebView.
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, process::Stdio, sync::Mutex};

pub struct Tools {
    pub profile: PathBuf,
    script: PathBuf,
    writes: Mutex<()>,
}
impl Tools {
    pub fn new(profile: PathBuf, script: PathBuf) -> Result<Self> {
        let profile = crate::settings::strip_verbatim(profile);
        let script = crate::settings::strip_verbatim(script);
        fs::create_dir_all(&profile)?;
        ensure!(
            script.is_file(),
            "Missing configuration tool: {}",
            script.display()
        );
        Ok(Self {
            profile,
            script,
            writes: Mutex::new(()),
        })
    }
    pub fn idle_helper(&self) -> PathBuf {
        self.script.with_file_name("idle.cjs")
    }
    #[cfg(windows)]
    pub fn shell_output_helper(&self) -> PathBuf {
        self.script.with_file_name("shell-output.cjs")
    }
    pub fn lock_writes(&self) -> std::sync::MutexGuard<'_, ()> {
        self.writes.lock().unwrap()
    }
    pub fn run(&self, channel: &str, args: Value) -> Result<Value> {
        self.execute(json!({"channel":channel,"args":args}))
    }
    pub fn execute(&self, call: Value) -> Result<Value> {
        // Only mutating file writers contend on `writes`; read-only lookups
        // (ui-settings, workspace browsing, provider/MCP listing, session tree,
        // prepare) run concurrently without serializing behind one mutex.
        let serial = matches!(
            call["channel"].as_str(),
            Some(
                "pi:set-ui-settings"
                    | "pi:workspace-add"
                    | "pi:workspace-close"
                    | "pi:workspace-reorder"
                    | "pi:forget-workspace"
                    | "pi:set-project-trust"
                    | "pi:archive-sessions"
                    | "pi:restore-sessions"
                    | "pi:delete-sessions"
                    | "pi:rename-session"
                    | "pi:skills-delete"
                    | "pi:mcp-save"
                    | "pi:mcp-delete"
                    | "pi:mcp-set-enabled"
                    | "pi:model-provider-save"
                    | "pi:model-provider-delete"
                    | "pi:model-provider-default"
                    | "pi-favorites"
                    | "remember"
                    | "repair"
                    | "cut"
            )
        );
        let _guard = serial.then(|| self.writes.lock().unwrap());
        let needs_network = matches!(
            call["channel"].as_str(),
            Some(
                "kernels:add"
                    | "kernels:check"
                    | "kernels:install"
                    | "update:check"
                    | "update:prepare"
                    | "pi:git-quick-commit"
                    | "pi:model-provider-catalog"
            )
        );
        let mut cmd = crate::child("node");
        crate::proxy::apply(&mut cmd, needs_network);
        let mut child = cmd
            .arg(&self.script)
            .arg(&self.profile)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let sent = {
            let mut stdin = child.stdin.take().unwrap();
            serde_json::to_writer(&mut stdin, &call)
        };
        let output = child.wait_with_output()?;
        sent?;
        if !output.status.success() {
            let stderr = crate::shell_output::decode(&output.stderr);
            let detail = stderr.trim();
            if detail.is_empty() {
                bail!("Configuration tool exited: {}", output.status);
            }
            eprintln!("Configuration tool stderr:\n{detail}");
            let summary = detail.lines().take(3).collect::<Vec<_>>().join(" | ");
            bail!("Configuration tool exited ({}): {summary}", output.status);
        }
        let mut reply: Value = serde_json::from_slice(&output.stdout)?;
        if let Some(error) = reply["error"].as_str() {
            bail!("{error}")
        }
        Ok(reply["data"].take())
    }
}
