//! Pure projection from Codex `app-server` JSON-RPC v2 messages into PiDesk's
//! canonical `TranscriptMessage`, `AgentEvent`, `SessionState`, and dialogs.
use crate::acp_project::now_ms;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

mod branches;
mod config;
mod events;
mod messages;
#[cfg(test)]
mod tests;
mod tools;
mod usage;

use config::CodexModelSpec;
use tools::tool_descriptor;
pub use tools::{build_approval_response, project_approval, ApprovalKind};

const MAX_PREVIEW_BYTES: usize = 8 * 1024;
fn clamp_text(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n…", &text[..end])
}

fn zero_usage() -> Value {
    json!({
        "input": 0,
        "output": 0,
        "cacheRead": 0,
        "cacheWrite": 0,
        "totalTokens": 0,
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0}
    })
}

fn string_vec(raw: &Value) -> Vec<String> {
    raw.as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn reasoning_text(item: &Value) -> String {
    let summary = string_vec(&item["summary"]);
    if !summary.is_empty() {
        return summary.join("\n");
    }
    string_vec(&item["content"]).join("\n")
}

pub struct CodexProjector {
    pub models: Vec<CodexModelSpec>,
    pub model_provider: String,
    pub login_required: bool,
    pub current_model: String,
    pub current_effort: String,
    fast_mode: bool,
    fast_mode_overridden: bool,
    pub approval_policy: String,
    pub sandbox_mode: String,
    pub approval_overridden: bool,
    pub sandbox_overridden: bool,
    pub session_name: Option<String>,
    pub first_message: String,
    messages: Vec<Value>,
    branches: Vec<branches::BranchPoint>,
    pub history_mode: Option<String>,
    initial_prompt: Option<String>,
    assistant_open: bool,
    assistant_ts: i64,
    blocks: Vec<Value>,
    text_idx: Option<usize>,
    thinking_idx: Option<usize>,
    streamed_text: HashSet<String>,
    streamed_thinking: HashSet<String>,
    started_tools: HashMap<String, String>,
    tool_outputs: HashMap<String, String>,
    last_error: Option<String>,
    turn_id: Option<String>,
    response_has_thinking: bool,
    pending_usage: Option<Value>,
    context_tokens: Option<u64>,
    context_window: Option<u64>,
    total_input: u64,
    total_output: u64,
    total_cache_read: u64,
    total_cache_write: u64,
    total_tokens: u64,
}

fn codex_usage_object(breakdown: &Value) -> Value {
    let input_raw = breakdown["inputTokens"].as_u64().unwrap_or(0);
    let cache_read = breakdown["cachedInputTokens"].as_u64().unwrap_or(0);
    let cache_write = breakdown["cacheWriteInputTokens"].as_u64().unwrap_or(0);
    let output = breakdown["outputTokens"].as_u64().unwrap_or(0);
    let reasoning = breakdown["reasoningOutputTokens"].as_u64().unwrap_or(0);
    let fresh_input = input_raw.saturating_sub(cache_read);
    let total = breakdown["totalTokens"].as_u64().unwrap_or_else(|| {
        fresh_input
            .saturating_add(cache_read)
            .saturating_add(cache_write)
            .saturating_add(output)
    });
    json!({
        "input": fresh_input,
        "output": output,
        "cacheRead": cache_read,
        "cacheWrite": cache_write,
        "reasoning": reasoning,
        "totalTokens": total,
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0},
    })
}

impl CodexProjector {
    pub fn new() -> Self {
        Self {
            models: Vec::new(),
            model_provider: "openai".to_owned(),
            login_required: false,
            current_model: String::new(),
            current_effort: "medium".to_owned(),
            fast_mode: false,
            fast_mode_overridden: false,
            approval_policy: String::new(),
            sandbox_mode: String::new(),
            approval_overridden: false,
            sandbox_overridden: false,
            session_name: None,
            first_message: String::new(),
            messages: Vec::new(),
            branches: Vec::new(),
            history_mode: None,
            initial_prompt: None,
            assistant_open: false,
            assistant_ts: 0,
            blocks: Vec::new(),
            text_idx: None,
            thinking_idx: None,
            streamed_text: HashSet::new(),
            streamed_thinking: HashSet::new(),
            started_tools: HashMap::new(),
            tool_outputs: HashMap::new(),
            last_error: None,
            turn_id: None,
            response_has_thinking: false,
            pending_usage: None,
            context_tokens: None,
            context_window: None,
            total_input: 0,
            total_output: 0,
            total_cache_read: 0,
            total_cache_write: 0,
            total_tokens: 0,
        }
    }

    pub fn messages(&self) -> Value {
        Value::Array(self.messages.clone())
    }

    /// Keep the old view available for rollback until the next thread opens.
    pub fn reset_for_thread(&mut self) -> Self {
        let mut fresh = Self::new();
        fresh.models = std::mem::take(&mut self.models);
        std::mem::replace(self, fresh)
    }

    pub fn message_count(&self) -> usize {
        self.messages.len()
    }

    fn note_first_message(&mut self, text: &str) {
        if self.first_message.is_empty() {
            self.first_message = text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(200)
                .collect();
        }
    }

    fn ensure_assistant(&mut self, out: &mut Vec<Value>, silent: bool) {
        if self.assistant_open {
            return;
        }
        self.assistant_open = true;
        self.assistant_ts = now_ms();
        self.blocks.clear();
        self.text_idx = None;
        self.thinking_idx = None;
        if !silent {
            out.push(json!({
                "type": "message_start",
                "message": self.build_assistant("streaming", None),
            }));
        }
    }

    fn build_assistant(&self, stop_reason: &str, error: Option<&str>) -> Value {
        let usage = self.pending_usage.clone().unwrap_or_else(zero_usage);
        let mut msg = json!({
            "role": "assistant",
            "content": self.blocks.clone(),
            "api": "codex-app-server",
            "provider": self.model_provider,
            "model": self.current_model,
            "usage": usage,
            "stopReason": stop_reason,
            "timestamp": if self.assistant_ts > 0 { self.assistant_ts } else { now_ms() },
        });
        if let Some(err) = error {
            msg["errorMessage"] = Value::String(err.to_owned());
        }
        msg
    }

    fn flush_assistant(
        &mut self,
        stop_reason: &str,
        error: Option<&str>,
        out: &mut Vec<Value>,
        silent: bool,
    ) {
        if !self.assistant_open {
            return;
        }
        let msg = self.build_assistant(stop_reason, error);
        self.assistant_open = false;
        self.blocks.clear();
        self.text_idx = None;
        self.thinking_idx = None;
        self.pending_usage = None;
        self.response_has_thinking = false;
        self.messages.push(msg.clone());
        if !silent {
            out.push(json!({"type": "message_end", "message": msg}));
        }
    }

    pub fn build_stats(&self, thread_id: &str, session_ref: &str) -> Value {
        let mut user_messages = 0usize;
        let mut assistant_messages = 0usize;
        let mut tool_calls = 0usize;
        for msg in &self.messages {
            match msg["role"].as_str() {
                Some("user") => user_messages += 1,
                Some("assistant") => {
                    assistant_messages += 1;
                    if let Some(blocks) = msg["content"].as_array() {
                        tool_calls += blocks.iter().filter(|b| b["type"] == "toolCall").count();
                    }
                }
                _ => {}
            }
        }
        let mut stats = json!({
            "sessionId": thread_id,
            "sessionFile": session_ref,
            "userMessages": user_messages,
            "assistantMessages": assistant_messages,
            "toolCalls": tool_calls,
            "totalMessages": self.messages.len(),
            "tokens": {
                "input": self.total_input,
                "output": self.total_output,
                "cacheRead": self.total_cache_read,
                "cacheWrite": self.total_cache_write,
                "total": self.total_tokens,
            },
            "cost": 0,
        });
        let window = self.context_window;
        if window.is_some() || self.context_tokens.is_some() {
            let tokens = self.context_tokens;
            let percent = tokens
                .zip(window)
                .map(|(t, w)| (t as f64 / w as f64) * 100.0);
            stats["contextUsage"] = json!({
                "tokens": tokens,
                "contextWindow": window,
                "percent": percent,
            });
        }
        stats
    }

    fn push_text_delta(&mut self, delta: &str, out: &mut Vec<Value>, silent: bool) {
        if delta.is_empty() {
            return;
        }
        self.ensure_assistant(out, silent);
        let idx = match self.text_idx {
            Some(i) => i,
            None => {
                let i = self.blocks.len();
                self.blocks.push(json!({"type": "text", "text": ""}));
                self.text_idx = Some(i);
                i
            }
        };
        if let Value::String(buf) = &mut self.blocks[idx]["text"] {
            buf.push_str(delta);
        }
        if !silent {
            out.push(json!({
                "type": "message_update",
                "assistantMessageEvent": {"type": "text_delta", "contentIndex": idx, "delta": delta},
            }));
        }
    }

    fn push_thinking_delta(&mut self, delta: &str, out: &mut Vec<Value>, silent: bool) {
        if delta.is_empty() {
            return;
        }
        self.ensure_assistant(out, silent);
        let idx = match self.thinking_idx {
            Some(i) => i,
            None => {
                let i = self.blocks.len();
                self.blocks
                    .push(json!({"type": "thinking", "thinking": ""}));
                self.thinking_idx = Some(i);
                i
            }
        };
        if let Value::String(buf) = &mut self.blocks[idx]["thinking"] {
            buf.push_str(delta);
        }
        if !silent {
            out.push(json!({
                "type": "message_update",
                "assistantMessageEvent": {"type": "thinking_delta", "contentIndex": idx, "delta": delta},
            }));
        }
    }

    pub fn replay_turns(&mut self, turns: &[Value]) {
        let mut ignored = Vec::new();
        for turn in turns {
            let mut boundary = turn["id"].as_str().filter(|id| !id.is_empty());
            let items = turn["items"].as_array().map(Vec::as_slice).unwrap_or(&[]);
            for item in items {
                match item["type"].as_str().unwrap_or("") {
                    "userMessage" => self.user_item(item, &mut ignored, true, boundary.take()),
                    "agentMessage" | "plan" => {
                        if let Some(text) = item["text"].as_str() {
                            self.push_text_delta(text, &mut ignored, true);
                            self.text_idx = None;
                        }
                    }
                    "reasoning" => {
                        let text = reasoning_text(item);
                        self.push_thinking_delta(&text, &mut ignored, true);
                        self.thinking_idx = None;
                    }
                    _ => {
                        if tool_descriptor(item).is_some() {
                            self.end_tool(item, &mut ignored, true);
                        }
                    }
                }
            }
            let status = turn["status"].as_str().unwrap_or("completed");
            let err = turn["error"]["message"].as_str();
            let stop = if status == "interrupted" {
                "aborted"
            } else if status == "failed" {
                "error"
            } else {
                "stop"
            };
            self.flush_assistant(stop, err, &mut ignored, true);
        }
    }

    pub fn finish_turn(&mut self, aborted: bool, error: Option<&str>) -> Vec<Value> {
        let mut out = Vec::new();
        let stop_reason = if error.is_some() {
            "error"
        } else if aborted {
            "aborted"
        } else {
            "stop"
        };
        if error.is_some() && !self.assistant_open {
            self.ensure_assistant(&mut out, false);
        }
        self.flush_assistant(stop_reason, error, &mut out, false);
        self.turn_id = None;
        self.pending_usage = None;
        self.streamed_text.clear();
        self.streamed_thinking.clear();
        self.tool_outputs.clear();
        self.started_tools.clear();
        self.initial_prompt = None;
        self.last_error = None;
        out.push(json!({"type": "agent_settled", "aborted": aborted}));
        out
    }
}
