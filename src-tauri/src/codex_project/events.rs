use super::*;

impl CodexProjector {
    pub fn handle_notification(&mut self, method: &str, params: &Value) -> (Vec<Value>, bool) {
        let mut out = Vec::new();
        match method {
            "turn/started" => {
                self.bind_turn(&params["turn"]);
                self.turn_id = params["turn"]["id"].as_str().map(str::to_owned);
                self.last_error = None;
                self.streamed_text.clear();
                self.streamed_thinking.clear();
                self.tool_outputs.clear();
                self.started_tools.clear();
            }
            "item/started" => {
                if let Some((id, name, args)) = tool_descriptor(&params["item"]) {
                    self.start_tool(id, name, args, &mut out, false);
                }
            }
            "item/agentMessage/delta" | "item/plan/delta" => {
                if let Some(id) = params["itemId"].as_str() {
                    self.streamed_text.insert(id.to_owned());
                }
                if let Some(delta) = params["delta"].as_str() {
                    self.push_text_delta(delta, &mut out, false);
                }
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                if let Some(id) = params["itemId"].as_str() {
                    self.streamed_thinking.insert(id.to_owned());
                }
                if let Some(delta) = params["delta"].as_str() {
                    // A summary can arrive after thousands of unseen reasoning tokens.
                    self.response_has_thinking |=
                        method == "item/reasoning/textDelta" && !delta.trim().is_empty();
                    self.push_thinking_delta(delta, &mut out, false);
                }
            }
            "item/reasoning/summaryPartAdded" => {
                let needs_break = self
                    .thinking_idx
                    .and_then(|i| self.blocks[i]["thinking"].as_str())
                    .is_some_and(|s| !s.is_empty() && !s.ends_with('\n'));
                if needs_break {
                    self.push_thinking_delta("\n", &mut out, false);
                }
            }
            "item/commandExecution/outputDelta" | "item/fileChange/outputDelta" => {
                const MAX_TOOL_OUTPUT_BYTES: usize = 64 * 1024;
                if let (Some(id), Some(delta)) =
                    (params["itemId"].as_str(), params["delta"].as_str())
                {
                    let buf = self.tool_outputs.entry(id.to_owned()).or_default();
                    buf.push_str(delta);
                    if buf.len() > MAX_TOOL_OUTPUT_BYTES {
                        let mut cut = buf.len() - MAX_TOOL_OUTPUT_BYTES;
                        while !buf.is_char_boundary(cut) {
                            cut += 1;
                        }
                        buf.drain(..cut);
                    }
                    let name = self
                        .started_tools
                        .get(id)
                        .map(String::as_str)
                        .unwrap_or("tool");
                    out.push(json!({
                        "type": "tool_execution_update",
                        "toolCallId": id,
                        "toolName": name,
                        "partialResult": {"content": [{"type": "text", "text": buf.clone()}]},
                    }));
                }
            }
            "item/mcpToolCall/progress" => {
                if let Some(id) = params["itemId"].as_str() {
                    let msg = params["message"].as_str().unwrap_or("");
                    if !msg.is_empty() {
                        let name = self
                            .started_tools
                            .get(id)
                            .map(String::as_str)
                            .unwrap_or("mcp");
                        out.push(json!({
                            "type": "tool_execution_update",
                            "toolCallId": id,
                            "toolName": name,
                            "partialResult": {"content": [{"type": "text", "text": msg}]},
                        }));
                    }
                }
            }
            "item/completed" => {
                let item = &params["item"];
                let id = item["id"].as_str().unwrap_or("");
                match item["type"].as_str().unwrap_or("") {
                    "userMessage" => self.user_item(item, &mut out, false, None),
                    "agentMessage" | "plan" => {
                        if !self.streamed_text.contains(id) {
                            if let Some(text) = item["text"].as_str() {
                                self.push_text_delta(text, &mut out, false);
                            }
                        }
                        self.text_idx = None;
                    }
                    "reasoning" => {
                        if !self.streamed_thinking.contains(id) {
                            let text = reasoning_text(item);
                            self.push_thinking_delta(&text, &mut out, false);
                        }
                        self.thinking_idx = None;
                    }
                    _ => {
                        if tool_descriptor(item).is_some() {
                            self.end_tool(item, &mut out, false);
                        }
                    }
                }
            }
            "thread/name/updated" => {
                if let Some(name) = params["threadName"].as_str().filter(|s| !s.is_empty()) {
                    self.session_name = Some(name.to_owned());
                    out.push(json!({"type": "session_info_changed", "name": name}));
                }
            }
            "thread/tokenUsage/updated" => self.update_usage(params, &mut out),
            "error" => {
                if params["willRetry"] != true {
                    let msg = params["error"]["message"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| params["error"].to_string());
                    if !msg.is_empty() && msg != "null" {
                        self.last_error = Some(msg);
                    }
                }
            }
            "turn/completed" => {
                let turn = &params["turn"];
                self.bind_turn(turn);
                let status = turn["status"].as_str().unwrap_or("completed");
                let aborted = status == "interrupted";
                let err = if status == "failed" {
                    turn["error"]["message"]
                        .as_str()
                        .map(str::to_owned)
                        .or_else(|| self.last_error.clone())
                        .or_else(|| Some("Codex turn failed".to_owned()))
                } else {
                    None
                };
                out.extend(self.finish_turn(aborted, err.as_deref()));
                return (out, true);
            }
            _ => {}
        }
        (out, false)
    }
}
