//! Native `pi --mode rpc` implementation of `SessionBackend`.
use crate::{backend::SessionBackend, harness::pi_capabilities, rpc::Rpc};
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::sync::Arc;

pub struct PiBackend {
    rpc: Arc<Rpc>,
}

impl PiBackend {
    pub fn new(rpc: Rpc) -> Self {
        Self { rpc: Arc::new(rpc) }
    }
}

/// Projects Pi's `thinkingLevel` and available levels into the unified
/// `configOptions` format while keeping the native field untouched.
pub fn pi_config_options(state: &Value, levels: Option<&Value>) -> Value {
    let current = state["thinkingLevel"].as_str().unwrap_or("off");
    let choices: Vec<Value> = levels
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|level| json!({"value": level, "name": level}))
                .collect()
        })
        .unwrap_or_default();
    json!([{
        "id": "thinking",
        "category": "thought_level",
        "name": "Thinking",
        "currentValue": current,
        "options": choices,
    }])
}

impl SessionBackend for PiBackend {
    fn capabilities(&self) -> Value {
        pi_capabilities()
    }

    fn state(&self) -> Result<Value> {
        self.rpc.request(json!({"type": "get_state"}))
    }

    fn probe_state(&self) -> Result<Value> {
        self.rpc.probe()
    }

    fn prompt(&self, cmd: Value) -> Result<Value> {
        self.rpc.request(cmd)
    }

    fn steer(&self, cmd: Value) -> Result<Value> {
        self.rpc.request(cmd)
    }

    fn abort(&self) -> Result<Value> {
        self.rpc.request(json!({"type": "abort"}))
    }

    fn get_messages(&self) -> Result<Value> {
        self.rpc.request(json!({"type": "get_messages"}))
    }

    fn get_models(&self) -> Result<Value> {
        Ok(self.rpc.request(json!({"type": "get_available_models"}))?["models"].take())
    }

    fn set_model(&self, provider: &Value, model_id: &Value) -> Result<Value> {
        self.rpc.request(json!({
            "type": "set_model",
            "provider": provider,
            "modelId": model_id,
        }))
    }

    fn set_config_option(&self, option_id: &str, value: &str) -> Result<Value> {
        if option_id != "thinking" {
            bail!("Unsupported config option for pi: {option_id}");
        }
        self.rpc
            .request(json!({"type": "set_thinking_level", "level": value}))?;
        let state = self.state()?;
        let levels = self
            .rpc
            .request(json!({"type": "get_available_thinking_levels"}))
            .ok()
            .map(|mut v| v["levels"].take());
        Ok(pi_config_options(&state, levels.as_ref()))
    }

    fn reply_dialog(&self, response: Value) -> Result<()> {
        self.rpc.send(response)
    }

    fn stop(&self) {
        self.rpc.stop()
    }

    fn ended(&self) -> bool {
        self.rpc.ended()
    }

    fn stderr_tail(&self) -> String {
        self.rpc.stderr_tail()
    }

    fn pi_rpc(&self) -> Option<&Arc<Rpc>> {
        Some(&self.rpc)
    }
}
