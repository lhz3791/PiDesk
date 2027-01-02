//! Uniform runtime interface implemented by every live harness backend.
//! Protocol-specific details stay inside each driver; callers talk to this trait.
use crate::rpc::Rpc;
use anyhow::Result;
use serde_json::Value;
use std::sync::Arc;

pub struct SwitchedSession {
    pub session_ref: String,
    pub capabilities: Value,
}

pub trait SessionBackend: Send + Sync {
    fn capabilities(&self) -> Value;
    fn state(&self) -> Result<Value>;
    fn probe_state(&self) -> Result<Value>;
    fn prompt(&self, cmd: Value) -> Result<Value>;
    fn steer(&self, _cmd: Value) -> Result<Value> {
        anyhow::bail!("Steering is not supported for this harness")
    }
    fn abort(&self) -> Result<Value>;
    fn get_messages(&self) -> Result<Value>;
    fn fork_messages(&self) -> Result<Value> {
        Ok(Value::Array(Vec::new()))
    }
    fn fork(&self, _id: &str) -> Result<Value> {
        anyhow::bail!("Forking is not supported for this harness")
    }
    fn revert(&self, _id: &str) -> Result<Value> {
        anyhow::bail!("Editing is not supported for this harness")
    }
    fn get_models(&self) -> Result<Value>;
    fn get_stats(&self) -> Result<Value> {
        Ok(Value::Null)
    }
    fn compact(&self, _instructions: Option<&str>) -> Result<Value> {
        anyhow::bail!("Compaction is not supported for this harness")
    }
    /// True when the backend emits its own `compaction_start`/`compaction_end` events.
    fn emits_compaction_events(&self) -> bool {
        false
    }
    fn set_model(&self, provider: &Value, model_id: &Value) -> Result<Value>;
    fn set_config_option(&self, option_id: &str, value: &str) -> Result<Value>;
    fn reply_dialog(&self, response: Value) -> Result<()>;
    fn stop(&self);
    fn ended(&self) -> bool;
    fn delete_remote(&self) -> Result<()> {
        Ok(())
    }
    fn rename_remote(&self, _name: &str) -> Result<()> {
        Ok(())
    }
    fn stderr_tail(&self) -> String;

    /// Switches an idle backend process to another session or a fresh one.
    /// Returns `Ok(None)` when the backend does not support in-place switching.
    fn switch_session(&self, _existing_id: Option<&str>) -> Result<Option<SwitchedSession>> {
        Ok(None)
    }

    /// Codex may retain the writer lock after `thread/unsubscribe` until it
    /// reports `thread/closed` or the app-server exits.
    fn holds_session_lock(&self, _session_ref: &str) -> bool {
        false
    }

    /// Escape hatch for Pi-specific RPC features (queue, fork, revert, compact,
    /// idle reuse, report cache). Returns `None` for non-Pi backends.
    fn pi_rpc(&self) -> Option<&Arc<Rpc>> {
        None
    }
}
