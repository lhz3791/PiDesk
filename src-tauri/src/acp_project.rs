//! Pure projection from ACP JSON-RPC messages and `session/update` notifications
//! into PiDesk's canonical `TranscriptMessage`, `AgentEvent`, and `SessionState`.
use crate::harness::{acp_default_capabilities, HarnessId};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

mod config;
#[cfg(test)]
mod tests;
mod updates;
mod usage;
pub use config::*;

const MAX_PREVIEW_BYTES: usize = 8 * 1024;

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn clamp_text(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) { end -= 1; }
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

pub fn project_permission(dialog_id: &str, params: &Value) -> Value {
    let tool = &params["toolCall"];
    let title = tool["title"]
        .as_str()
        .or_else(|| params["title"].as_str())
        .unwrap_or("Permission required");
    let tool_name = tool["kind"]
        .as_str()
        .or_else(|| tool["name"].as_str())
        .unwrap_or(title);
    let preview = if !tool["rawInput"].is_null() {
        serde_json::to_string_pretty(&tool["rawInput"]).unwrap_or_default()
    } else if !tool["content"].is_null() {
        format_tool_content(&tool["content"], &Value::Null)
    } else {
        String::new()
    };
    let options: Vec<Value> = params["options"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|opt| {
            let option_id = opt["optionId"].as_str()?;
            let name = opt["name"].as_str().unwrap_or(option_id);
            let kind = match opt["kind"].as_str().unwrap_or("allow_once") {
                "allow_always" => "allow_always",
                "reject_once" => "reject_once",
                "reject_always" => "reject_always",
                _ => "allow_once",
            };
            Some(json!({"optionId": option_id, "name": name, "kind": kind}))
        })
        .collect();
    let mut req = json!({
        "type": "extension_ui_request",
        "id": dialog_id,
        "method": "permission",
        "title": title,
        "toolName": tool_name,
        "permissionOptions": options,
    });
    if !preview.is_empty() {
        req["toolPreview"] = Value::String(clamp_text(&preview, MAX_PREVIEW_BYTES));
    }
    req
}

fn content_text(content: &Value) -> Option<String> {
    if let Some(s) = content.as_str() {
        return Some(s.to_owned());
    }
    match content["type"].as_str() {
        Some("text") => content["text"].as_str().map(str::to_owned),
        Some("content") => content_text(&content["content"]),
        _ => None,
    }
}

pub(crate) fn format_tool_content(content: &Value, raw_output: &Value) -> String {
    let mut parts = Vec::new();
    for item in content.as_array().into_iter().flatten() {
        match item["type"].as_str() {
            Some("content") => {
                if let Some(text) = content_text(&item["content"]) {
                    parts.push(text);
                }
            }
            Some("diff") => parts.push(format!(
                "diff: {}\n{}",
                item["path"].as_str().unwrap_or("file"),
                item["newText"].as_str().unwrap_or("")
            )),
            Some("terminal") => {
                if let Some(id) = item["terminalId"].as_str() {
                    parts.push(format!("[terminal {id}]"));
                }
            }
            _ => {
                if let Some(text) = content_text(item) {
                    parts.push(text);
                }
            }
        }
    }
    if parts.is_empty() && !raw_output.is_null() {
        if let Some(s) = raw_output.as_str() {
            parts.push(s.to_owned());
        } else if let Some(s) = raw_output["output_for_prompt"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            parts.push(s.to_owned());
        } else if let Ok(s) = serde_json::to_string_pretty(raw_output) {
            parts.push(s);
        }
    }
    parts.join("\n")
}

pub struct AcpProjector {
    harness: HarnessId,
    pub replaying: bool,
    pub config_options: Value,
    pub model_meta: HashMap<String, (u64, bool)>,
    pub session_permissions: Option<Value>,
    pub session_name: Option<String>,
    pub first_message: String,
    messages: Vec<Value>,
    pending_user: Option<String>,
    pending_user_id: Option<String>,
    steer_echoes: Vec<Value>,
    assistant_open: bool,
    assistant_ts: i64,
    blocks: Vec<Value>,
    text_idx: Option<usize>,
    thinking_idx: Option<usize>,
    tool_indices: HashMap<String, usize>,
    response: usage::Response,
    refresh_totals: bool,
    usage_epoch: std::sync::Arc<()>,
    context_used: Option<u64>,
    last_response: Option<Value>,
    context_size: Option<u64>,
    total_input: u64,
    total_output: u64,
    total_cache_read: u64,
    total_cache_write: u64,
    total_tokens: u64,
    cost_total: f64,
}

impl AcpProjector {
    pub fn new(harness: HarnessId) -> Self {
        Self {
            harness,
            replaying: false,
            config_options: json!([]),
            model_meta: HashMap::new(),
            session_permissions: None,
            session_name: None,
            first_message: String::new(),
            messages: Vec::new(),
            pending_user: None,
            pending_user_id: None,
            steer_echoes: Vec::new(),
            assistant_open: false,
            assistant_ts: 0,
            blocks: Vec::new(),
            text_idx: None,
            thinking_idx: None,
            tool_indices: HashMap::new(),
            response: usage::Response::default(),
            refresh_totals: false,
            usage_epoch: Default::default(),
            context_used: None,
            last_response: None,
            context_size: None,
            total_input: 0,
            total_output: 0,
            total_cache_read: 0,
            total_cache_write: 0,
            total_tokens: 0,
            cost_total: 0.0,
        }
    }

    pub fn harness(&self) -> HarnessId {
        self.harness
    }

    pub fn messages(&self) -> Value {
        Value::Array(self.messages.clone())
    }

    // The live ACP echo has no id. Only bind native ids when the prompt
    // sequence still matches, so a stale view cannot edit a duplicate by mistake.
    pub fn bind_prompt_ids(&mut self, points: &[Value]) -> bool {
        let users = self.messages.iter().filter(|m| m["role"] == "user");
        if users.clone().count() != points.len()
            || !users.zip(points).all(|(msg, point)| {
                let content = &msg["content"];
                let text = content.as_str().or_else(|| content[0]["text"].as_str());
                text == point["text"].as_str()
                    && (msg["entryId"].is_null() || msg["entryId"] == point["entryId"])
            })
        {
            return false;
        }
        for (msg, point) in self
            .messages
            .iter_mut()
            .filter(|m| m["role"] == "user")
            .zip(points)
        {
            msg["entryId"] = point["entryId"].clone();
        }
        true
    }

    pub fn prompt_position(&self, id: &str) -> Option<usize> {
        self.messages
            .iter()
            .position(|m| m["role"] == "user" && m["entryId"] == id)
    }

    pub fn retain_prefix(&mut self, mut previous: Self, end: usize) {
        previous.messages.truncate(end);
        *self = Self::new(previous.harness);
        self.messages = previous.messages;
        self.refresh_totals = true;
        self.config_options = previous.config_options;
        self.model_meta = previous.model_meta;
        self.session_permissions = previous.session_permissions;
        self.session_name = previous.session_name;
        if end > 0 {
            self.first_message = previous.first_message;
        }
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

    fn flush_user(&mut self) {
        if let Some(text) = self.pending_user.take() {
            self.note_first_message(&text);
            let mut msg = json!({"role":"user", "content":text, "timestamp":now_ms()});
            if let Some(id) = self.pending_user_id.take() {
                msg["entryId"] = json!(id);
            }
            self.messages.push(msg);
        }
    }

    fn ensure_assistant(&mut self, out: &mut Vec<Value>) {
        if self.assistant_open {
            return;
        }
        self.flush_user();
        self.assistant_open = true;
        self.assistant_ts = now_ms();
        self.blocks.clear();
        self.text_idx = None;
        self.thinking_idx = None;
        if !self.replaying {
            let msg = self.build_assistant("streaming", None, None);
            out.push(json!({"type": "message_start", "message": msg}));
        }
    }

    fn build_assistant(
        &self,
        stop_reason: &str,
        error: Option<&str>,
        usage: Option<&Value>,
    ) -> Value {
        let model = current_model_with_meta(&self.config_options, self.harness, &self.model_meta);
        let usage_val = usage.cloned().unwrap_or_else(zero_usage);
        let mut msg = json!({
            "role": "assistant",
            "content": self.blocks.clone(),
            "api": "acp",
            "provider": model.as_ref().and_then(|m| m["provider"].as_str()).unwrap_or(self.harness.as_str()),
            "model": model.as_ref().and_then(|m| m["id"].as_str()).unwrap_or(""),
            "usage": usage_val,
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
        usage: Option<&Value>,
        out: &mut Vec<Value>,
    ) {
        if !self.assistant_open {
            return;
        }
        let msg = self.build_assistant(stop_reason, error, usage);
        self.assistant_open = false;
        self.blocks.clear();
        self.tool_indices.clear();
        self.text_idx = None;
        self.thinking_idx = None;
        self.messages.push(msg.clone());
        if !self.replaying {
            out.push(json!({"type": "message_end", "message": msg}));
        }
    }

    pub fn build_stats(&self, session_id: &str, session_ref: &str) -> Value {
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
            "sessionId": session_id,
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
            "cost": self.cost_total,
        });
        if let Some(last) = &self.last_response {
            stats["lastResponse"] = last.clone();
        }
        if let Some(snapshot) = &self.response.snapshot {
            for key in ["input", "output", "cacheRead", "cacheWrite"] {
                stats["tokens"][key] = snapshot["tokens"][key].clone();
            }
            stats["tokens"]["total"] = snapshot["tokens"]["totalTokens"].clone();
            if snapshot["cost"].is_number() {
                stats["cost"] = snapshot["cost"].clone();
            }
        }
        let window = self.context_size.filter(|w| *w > 0);
        if window.is_some() || self.context_used.is_some() {
            let tokens = self.context_used;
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

    pub fn record_user_prompt(&mut self, text: &str, images: Option<&Value>) -> Vec<Value> {
        let mut out = Vec::new();
        self.flush_assistant("stop", None, None, &mut out);
        (self.refresh_totals, self.last_response, self.response.reported_context) = (false, None, false);
        self.response.started = now_ms();
        out.extend([json!({"type":"agent_start"}), json!({"type":"turn_start"})]);
        self.note_first_message(text);
        self.echo_user(Self::user_message(text, images), &mut out);
        out
    }

    pub fn awaiting_first_response(&self) -> bool {
        !self.assistant_open && self.response.steers == 0
    }

    // OpenCode does not echo steers live. It can still stream the rest of
    // the same assistant message after accepting one. Announce the pending
    // user row at once for every connected view, but keep it out of `messages`
    // until the next response boundary so replay order stays exact.
    pub fn record_steer(&mut self, text: &str, images: Option<&Value>) -> Vec<Value> {
        self.response.steers += 1;
        let msg = Self::user_message(text, images);
        self.steer_echoes.push(msg.clone());
        vec![json!({"type": "message_start", "message": msg, "steer": true})]
    }

    fn flush_steers(&mut self, out: &mut Vec<Value>) {
        if self.steer_echoes.is_empty() {
            return;
        }
        self.flush_assistant("stop", None, None, out);
        for msg in std::mem::take(&mut self.steer_echoes) {
            self.messages.push(msg.clone());
            out.push(json!({"type": "message_end", "message": msg}));
        }
    }

    fn user_message(text: &str, images: Option<&Value>) -> Value {
        let content = match images.and_then(Value::as_array).filter(|a| !a.is_empty()) {
            Some(imgs) => {
                let mut blocks = vec![json!({"type": "text", "text": text})];
                blocks.extend(imgs.iter().cloned());
                Value::Array(blocks)
            }
            None => Value::String(text.to_owned()),
        };
        json!({"role":"user", "content":content, "timestamp":now_ms()})
    }

    fn echo_user(&mut self, msg: Value, out: &mut Vec<Value>) {
        self.messages.push(msg.clone());
        out.push(json!({"type":"message_start","message":msg}));
        out.push(json!({"type":"message_end","message":msg}));
    }

    pub fn finish_turn(
        &mut self,
        aborted: bool,
        error: Option<&str>,
        raw_usage: Option<&Value>,
    ) -> Vec<Value> {
        let mut out = Vec::new();
        let stop_reason = if error.is_some() {
            "error"
        } else if aborted {
            "aborted"
        } else {
            "stop"
        };
        if error.is_some() && !self.assistant_open {
            self.ensure_assistant(&mut out);
        }
        self.refresh_totals = true;
        let usage = self.finish_usage(raw_usage, &mut out);
        self.flush_assistant(stop_reason, error, usage.as_ref(), &mut out);
        self.flush_steers(&mut out);
        out.push(json!({"type": "agent_settled", "aborted": aborted}));
        out
    }

    pub fn finish_replay(&mut self) {
        let mut ignored = Vec::new();
        self.flush_user();
        self.flush_assistant("stop", None, None, &mut ignored);
        self.replaying = false;
        self.refresh_totals = true;
    }
}
