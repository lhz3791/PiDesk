use super::*;
use crate::harness::SessionRef;

impl Service {
    pub(super) fn preview_messages(&self, path: &str) -> Result<Value> {
        let session = SessionRef::parse(path)?;
        let driver = crate::kernel::registry().get(session.harness);
        let cwd = if driver.policy().dormant_preview {
            None
        } else {
            // The renderer can select a listed thread, never a runtime or working directory.
            let owner = self
                .agents
                .acp_sessions
                .cwd_of(path)
                .context("Session not found")?;
            Some(self.root(&Value::String(owner))?)
        };
        driver.preview_messages(path, cwd.as_deref(), &session, &self.agents)
    }
}
