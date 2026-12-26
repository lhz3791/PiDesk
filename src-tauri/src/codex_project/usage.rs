//! Codex reports one model response and a thread snapshot together. Several
//! responses (including tool calls) can belong to the same transcript message.
use super::*;

impl CodexProjector {
    pub(super) fn update_usage(&mut self, params: &Value, out: &mut Vec<Value>) {
        if let (Some(active), Some(id)) = (&self.turn_id, params["turnId"].as_str()) {
            if active != id {
                return;
            }
        }
        let usage = &params["tokenUsage"];
        let mut advanced = true;
        if usage["total"].is_object() {
            let total = codex_usage_object(&usage["total"]);
            let tokens = total["totalTokens"].as_u64().unwrap_or(0);
            // Resume and rate-limit updates can repeat the previous snapshot.
            if self.turn_id.is_some() && tokens < self.total_tokens {
                return;
            }
            advanced = tokens > self.total_tokens;
            self.total_input = total["input"].as_u64().unwrap_or(0);
            self.total_output = total["output"].as_u64().unwrap_or(0);
            self.total_cache_read = total["cacheRead"].as_u64().unwrap_or(0);
            self.total_cache_write = total["cacheWrite"].as_u64().unwrap_or(0);
            self.total_tokens = tokens;
        }
        // A provider can report counts without a limit. An explicit null
        // invalidates a previous model's window, including on resume.
        if let Some(window) = usage.get("modelContextWindow") {
            self.context_window = window.as_u64().filter(|w| *w > 0);
        }
        if !usage["last"].is_object() {
            return;
        }
        let last = codex_usage_object(&usage["last"]);
        self.context_tokens = last["totalTokens"].as_u64();
        if !advanced || (!self.assistant_open && self.turn_id.is_none()) {
            return;
        }
        let pending = self.pending_usage.get_or_insert_with(zero_usage);
        for field in [
            "input",
            "output",
            "cacheRead",
            "cacheWrite",
            "reasoning",
            "totalTokens",
        ] {
            let count = pending[field].as_u64().unwrap_or(0);
            pending[field] = count
                .saturating_add(last[field].as_u64().unwrap_or(0))
                .into();
        }

        // Hidden reasoning happened before the visible stream began. Keep it
        // in usage, but don't time it against just the visible answer.
        let output = last["output"].as_u64().unwrap_or(0);
        let streamed = if self.response_has_thinking {
            output
        } else {
            output.saturating_sub(last["reasoning"].as_u64().unwrap_or(0))
        };
        self.response_has_thinking = false;
        out.push(json!({"type": "response_usage", "streamedOutput": streamed}));
    }
}
