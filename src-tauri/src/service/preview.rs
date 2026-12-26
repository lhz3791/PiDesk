use super::*;
use crate::harness::{probe_one, HarnessId, HarnessProtocol, SessionRef};

impl Service {
    pub(super) fn preview_messages(&self, path: &str) -> Result<Value> {
        let session = SessionRef::parse(path)?;
        match session.harness {
            HarnessId::Pi => self.agents.stored_messages(path),
            HarnessId::Codex => {
                // The renderer can select a listed thread, never a runtime or working directory.
                let owner = self
                    .agents
                    .acp_sessions
                    .cwd_of(path)
                    .context("Session not found")?;
                let cwd = self.root(&Value::String(owner))?;
                let runtime = probe_one(HarnessId::Codex, None);
                ensure!(
                    runtime.protocol == HarnessProtocol::CodexAppServer,
                    "Read-only preview requires Codex app-server"
                );
                let exe = runtime
                    .executable
                    .filter(|_| runtime.available)
                    .context("Codex CLI is not installed on this machine")?;
                let rows =
                    crate::codex_backend::read_only_messages(&exe, &cwd, &session.native_id)?;
                Ok(self.events.history.rows(rows))
            }
            _ => bail!("Read-only session preview unavailable"),
        }
    }
}
