//! OpenCode sends a prompt total over ACP even when it made several model calls.
use super::*;

#[derive(Default)]
pub(super) struct Response {
    split: bool,
    id: Option<String>,
    thinking: bool,
    usage: Option<Value>,
    last_tokens: Option<Value>,
}

fn acp_usage_object(usage: &Value, harness: HarnessId) -> Value {
    let pick_u64 = |keys: &[&str]| -> u64 {
        for key in keys {
            if let Some(v) = usage.get(*key).and_then(Value::as_u64) {
                return v;
            }
        }
        0
    };
    let input = pick_u64(&["inputTokens", "input_tokens", "input"]);
    let output = pick_u64(&["outputTokens", "output_tokens", "output"]);
    let cache_read = usage["cachedReadTokens"]
        .as_u64()
        .or_else(|| usage["cacheRead"].as_u64())
        .or_else(|| usage["cache_read_input_tokens"].as_u64())
        .or_else(|| usage["cache"]["read"].as_u64())
        .unwrap_or(0);
    let cache_write = usage["cachedWriteTokens"]
        .as_u64()
        .or_else(|| usage["cacheWrite"].as_u64())
        .or_else(|| usage["cache_creation_input_tokens"].as_u64())
        .or_else(|| usage["cache"]["write"].as_u64())
        .unwrap_or(0);
    let reasoning = pick_u64(&["thoughtTokens", "reasoningTokens", "reasoning"]);
    let reported = usage["totalTokens"]
        .as_u64()
        .or_else(|| usage["total_tokens"].as_u64())
        .or_else(|| usage["total"].as_u64());
    // OpenCode reports reasoning separately. PiDesk counts it as a subset
    // of output. Honour providers whose total already includes it in output.
    let base = input
        .saturating_add(output)
        .saturating_add(cache_read)
        .saturating_add(cache_write);
    let extra = if harness == HarnessId::OpenCode && reported != Some(base) {
        reasoning
    } else {
        0
    };
    let output = output.saturating_add(extra);
    let total = reported.unwrap_or_else(|| base.saturating_add(extra));
    json!({
        "input": input,
        "output": output,
        "cacheRead": cache_read,
        "cacheWrite": cache_write,
        "reasoning": reasoning,
        "totalTokens": total,
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0},
    })
}

impl AcpProjector {
    pub(super) fn note_response(&mut self, update: &Value, out: &mut Vec<Value>) {
        if self.replaying || self.harness != HarnessId::OpenCode {
            return;
        }
        let thought = update["sessionUpdate"] == "agent_thought_chunk";
        if let Some(id) = update["messageId"].as_str().filter(|s| !s.is_empty()) {
            // OpenCode suffixes thought part ids within the same assistant response.
            let id = id.split_once(":reasoning:").map_or(id, |(base, _)| base);
            if self.response.id.as_deref().is_some_and(|prev| prev != id) {
                self.end_response(out);
            }
            self.response.id.get_or_insert_with(|| id.to_owned());
        }
        self.response.thinking |= thought;
    }

    pub(super) fn end_response(&mut self, out: &mut Vec<Value>) {
        self.response.split = true;
        self.response.id = None;
        self.response.thinking = false;
        // ACP has no count for this individual step. Keep the live estimate
        // and anchor the next window on its own first token after the tool.
        out.push(json!({"type":"response_usage"}));
    }

    pub fn final_response_id(&self) -> Option<&str> {
        self.response.id.as_deref().filter(|_| self.response.split)
    }

    pub fn set_final_tokens(&mut self, tokens: Value) {
        self.response.last_tokens = Some(acp_usage_object(&tokens, self.harness));
    }

    fn add_usage(&mut self, u: &Value) {
        self.total_input = self
            .total_input
            .saturating_add(u["input"].as_u64().unwrap_or(0));
        self.total_output = self
            .total_output
            .saturating_add(u["output"].as_u64().unwrap_or(0));
        self.total_cache_read = self
            .total_cache_read
            .saturating_add(u["cacheRead"].as_u64().unwrap_or(0));
        self.total_cache_write = self
            .total_cache_write
            .saturating_add(u["cacheWrite"].as_u64().unwrap_or(0));
        self.total_tokens = self
            .total_tokens
            .saturating_add(u["totalTokens"].as_u64().unwrap_or(0));
    }

    pub fn take_totals_refresh(&mut self) -> Option<usize> {
        std::mem::take(&mut self.refresh_totals).then_some(self.message_count())
    }

    pub fn restore_usage(&mut self, session: &Value, count: usize) {
        // Never overwrite newer local usage with an earlier session read.
        if self.message_count() != count {
            return;
        }
        let tokens = &session["tokens"];
        if !tokens["input"].is_u64() || !tokens["output"].is_u64() {
            return;
        }
        let usage = acp_usage_object(tokens, self.harness);
        if usage["totalTokens"].as_u64().unwrap_or(0) < self.total_tokens {
            return;
        }
        self.total_input = usage["input"].as_u64().unwrap_or(0);
        self.total_output = usage["output"].as_u64().unwrap_or(0);
        self.total_cache_read = usage["cacheRead"].as_u64().unwrap_or(0);
        self.total_cache_write = usage["cacheWrite"].as_u64().unwrap_or(0);
        self.total_tokens = usage["totalTokens"].as_u64().unwrap_or(0);
        if let Some(cost) = session["cost"].as_f64().filter(|c| *c >= 0.0) {
            self.cost_total = cost;
        }
    }

    pub(super) fn note_usage(&mut self, raw: &Value) {
        let usage = acp_usage_object(raw, self.harness);
        if self.harness == HarnessId::OpenCode && !self.replaying {
            // A prompt result takes precedence over an interim snapshot.
            self.response.usage = Some(usage);
        } else {
            self.add_usage(&usage);
        }
    }

    pub(super) fn finish_usage(
        &mut self,
        raw: Option<&Value>,
        out: &mut Vec<Value>,
    ) -> Option<Value> {
        let response = std::mem::take(&mut self.response);
        let usage = raw
            .filter(|u| u.is_object())
            .map(|u| acp_usage_object(u, self.harness))
            .or(response.usage);
        if let Some(u) = &usage {
            self.add_usage(u);
        }
        if self.harness == HarnessId::OpenCode && self.assistant_open {
            let sample = if response.split {
                response.last_tokens.as_ref()
            } else {
                usage.as_ref()
            };
            if let Some(tokens) = sample {
                let output = tokens["output"].as_u64().unwrap_or(0);
                let hidden = if response.thinking {
                    0
                } else {
                    tokens["reasoning"].as_u64().unwrap_or(0)
                };
                out.push(
                    json!({"type":"response_usage","streamedOutput":output.saturating_sub(hidden)}),
                );
            }
        }
        usage
    }
}
