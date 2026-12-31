use super::*;

// OpenCode starts parallel calls with {} or just cwd. Later updates
// may repeat identical inputs with each output snapshot.
fn update_arguments<'a>(block: &'a mut Value, input: &Value) -> Option<&'a Value> {
    let input = input.as_object()?;
    let args = &mut block["arguments"];
    if input
        .iter()
        .all(|(key, value)| args.get(key) == Some(value))
    {
        return None;
    }
    args.as_object_mut()?.extend(input.clone());
    Some(args)
}

impl AcpProjector {
    pub fn is_live_activity(&self, params: &Value) -> bool {
        let update = &params["update"];
        match update["sessionUpdate"].as_str().unwrap_or_default() {
            "agent_message_chunk" | "agent_thought_chunk" => {
                content_text(&update["content"]).is_some()
            }
            "tool_call" => update["toolCallId"].as_str().is_some(),
            "tool_call_update" => update["toolCallId"].as_str().is_some_and(|id| {
                self.tool_indices.contains_key(id)
                    || !matches!(
                        update["status"].as_str().unwrap_or("in_progress"),
                        "completed" | "failed"
                    )
            }),
            _ => false,
        }
    }

    pub fn begin_background_turn(&mut self) -> Vec<Value> {
        let mut out = Vec::new();
        self.flush_assistant("stop", None, None, &mut out);
        self.refresh_totals = false;
        self.last_response = None;
        self.response.reported_context = false;
        self.response.started = now_ms();
        out.push(json!({"type": "agent_start"}));
        out.push(json!({"type": "turn_start"}));
        out
    }

    pub fn handle_update(&mut self, params: &Value) -> Vec<Value> {
        let mut out = Vec::new();
        let update = &params["update"];
        match update["sessionUpdate"].as_str().unwrap_or_default() {
            "user_message_chunk" => {
                if self.replaying {
                    if let Some(text) = content_text(&update["content"]) {
                        self.flush_assistant("stop", None, None, &mut out);
                        if let Some(id) = update["messageId"].as_str() {
                            // Interrupted turns can replay two prompts without an assistant between them.
                            if self.pending_user_id.as_deref() != Some(id) {
                                self.flush_user();
                                self.pending_user_id = Some(id.to_owned());
                            }
                        }
                        self.pending_user
                            .get_or_insert_with(String::new)
                            .push_str(&text);
                    }
                }
            }
            "agent_message_chunk" => {
                if let Some(delta) = content_text(&update["content"]) {
                    self.note_response(update, &delta, &mut out);
                    self.ensure_assistant(&mut out);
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
                        buf.push_str(&delta);
                    }
                    if !self.replaying {
                        out.push(json!({
                            "type": "message_update",
                            "assistantMessageEvent": {
                                "type": "text_delta",
                                "contentIndex": idx,
                                "delta": delta,
                            }
                        }));
                    }
                }
            }
            "agent_thought_chunk" => {
                if let Some(delta) = content_text(&update["content"]) {
                    self.note_response(update, &delta, &mut out);
                    self.ensure_assistant(&mut out);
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
                        buf.push_str(&delta);
                    }
                    if !self.replaying {
                        out.push(json!({
                            "type": "message_update",
                            "assistantMessageEvent": {
                                "type": "thinking_delta",
                                "contentIndex": idx,
                                "delta": delta,
                            }
                        }));
                    }
                }
            }
            "tool_call" => {
                let Some(id) = update["toolCallId"].as_str() else {
                    return out;
                };
                // OpenCode can use the command itself as the title during replay.
                // Grok Build carries its canonical tool id in `_meta["x.ai/tool"]["name"]`.
                let name = update["name"]
                    .as_str()
                    .filter(|name| !name.is_empty())
                    .or_else(|| {
                        update["_meta"]["x.ai/tool"]["name"]
                            .as_str()
                            .filter(|name| !name.is_empty())
                    })
                    .or_else(|| update["title"].as_str())
                    .or_else(|| update["kind"].as_str())
                    .unwrap_or("tool");
                let args = update
                    .get("rawInput")
                    .filter(|v| v.is_object())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                self.note_response(update, "", &mut out);
                self.ensure_assistant(&mut out);
                // Break text/thinking accumulation so prose after a tool call starts a fresh block.
                self.text_idx = None;
                self.thinking_idx = None;
                let idx = self.blocks.len();
                self.tool_indices.insert(id.to_owned(), idx);
                self.blocks.push(json!({
                    "type": "toolCall",
                    "id": id,
                    "name": name,
                    "arguments": args,
                }));
                if !self.replaying {
                    out.push(json!({
                        "type": "message_update",
                        "assistantMessageEvent": {
                            "type": "toolcall_start",
                            "contentIndex": idx,
                            "id": id,
                            "toolName": name,
                        }
                    }));
                    let args_json = serde_json::to_string(&args).unwrap_or_default();
                    if !args_json.is_empty() && args_json != "{}" {
                        out.push(json!({
                            "type": "message_update",
                            "assistantMessageEvent": {
                                "type": "toolcall_delta",
                                "contentIndex": idx,
                                "delta": args_json,
                            }
                        }));
                    }
                    out.push(json!({
                        "type": "tool_execution_start",
                        "toolCallId": id,
                        "toolName": name,
                        "args": args,
                    }));
                    // ACP reports prompt totals. Split samples before any tool wait.
                    self.end_tool_response(id, &mut out);
                }
            }
            "tool_call_update" => {
                let Some(id) = update["toolCallId"].as_str() else {
                    return out;
                };
                let call = self
                    .tool_indices
                    .get(id)
                    .and_then(|&i| self.blocks.get_mut(i));
                let name = call
                    .as_ref()
                    .and_then(|block| block["name"].as_str())
                    .or_else(|| update["title"].as_str())
                    .unwrap_or("tool")
                    .to_owned();
                // Keep the settled block and the live chip in sync even if
                // the first arguments arrive with the final result.
                if let Some(args) =
                    call.and_then(|block| update_arguments(block, &update["rawInput"]))
                {
                    if !self.replaying {
                        out.push(json!({
                            "type": "tool_execution_update",
                            "toolCallId": id,
                            "toolName": name,
                            "args": args,
                        }));
                    }
                }
                let text = format_tool_content(&update["content"], &update["rawOutput"]);
                let status = update["status"].as_str().unwrap_or("in_progress");
                let content = if text.is_empty() {
                    json!([])
                } else {
                    json!([{"type": "text", "text": text}])
                };
                if matches!(status, "completed" | "failed") {
                    self.tool_indices.remove(id);
                    // OpenCode and Grok can complete shell tools even when the command fails.
                    let is_error = status == "failed"
                        || (self.harness == HarnessId::OpenCode
                            && matches!(name.as_str(), "shell" | "bash" | "powershell")
                            && update["rawOutput"]["metadata"]["exit"]
                                .as_i64()
                                .is_some_and(|code| code != 0))
                        || (self.harness == HarnessId::Grok
                            && (update["rawOutput"]["exit_code"]
                                .as_i64()
                                .is_some_and(|code| code != 0)
                                || update["rawOutput"]["timed_out"] == true));
                    self.messages.push(json!({
                        "role": "toolResult",
                        "toolCallId": id,
                        "toolName": name,
                        "content": content,
                        "isError": is_error,
                        "timestamp": now_ms(),
                    }));
                    if !self.replaying {
                        out.push(json!({
                            "type": "tool_execution_end",
                            "toolCallId": id,
                            "toolName": name,
                            "isError": is_error,
                            "result": {"content": content},
                        }));
                    }
                } else if !self.replaying && !text.is_empty() {
                    out.push(json!({
                        "type": "tool_execution_update",
                        "toolCallId": id,
                        "toolName": name,
                        "partialResult": {"content": content},
                    }));
                }
            }
            "config_option_update" => {
                self.config_options =
                    merge_config_options(&self.config_options, extract_config_options(update));
                self.sync_model_context_window();
                if !self.replaying {
                    out.push(json!({
                        "type": "config_options_changed",
                        "configOptions": self.visible_options(),
                    }));
                }
            }
            "current_mode_update" => {
                if let Some(mode) = update["currentModeId"].as_str() {
                    if let Some(arr) = self.config_options.as_array_mut() {
                        for opt in arr.iter_mut() {
                            if opt["id"] == "mode" || opt["category"] == "mode" {
                                opt["currentValue"] = Value::String(mode.to_owned());
                            }
                        }
                    }
                    if !self.replaying {
                        out.push(json!({
                            "type": "config_options_changed",
                            "configOptions": self.visible_options(),
                        }));
                    }
                }
            }
            "session_info_update" => {
                if let Some(title) = update["title"].as_str().filter(|s| !s.is_empty()) {
                    self.session_name = Some(title.to_owned());
                    if !self.replaying {
                        out.push(json!({"type": "session_info_changed", "name": title}));
                    }
                }
            }
            "usage_update" => {
                if let Some(used) = update["used"].as_u64() {
                    self.context_used = Some(used);
                    self.response.reported_context = true;
                }
                if let Some(size) = update["size"].as_u64().filter(|s| *s > 0) {
                    self.context_size = Some(size);
                }
                if let Some(amount) = update["cost"]["amount"]
                    .as_f64()
                    .filter(|a| a.is_finite() && *a >= 0.0)
                {
                    self.cost_total = amount;
                }
                let extra = update
                    .get("usage")
                    .or_else(|| update.get("tokens"))
                    .filter(|v| v.is_object());
                if let Some(raw) = extra {
                    self.note_usage(raw);
                }
            }
            _ => {}
        }
        out
    }

    /// Projects Grok Build's `_x.ai/session_notification` updates (auto-compaction,
    /// turn usage) into canonical PiDesk events.
    pub fn handle_grok_notification(&mut self, params: &Value) -> Vec<Value> {
        if self.replaying {
            return Vec::new();
        }
        let update = &params["update"];
        match update["sessionUpdate"].as_str().unwrap_or_default() {
            "auto_compact_started" => {
                if let Some(used) = update["tokens_used"].as_u64() {
                    self.context_used = Some(used);
                }
                if let Some(window) = update["context_window"].as_u64().filter(|w| *w > 0) {
                    self.context_size = Some(window);
                }
                vec![json!({"type": "compaction_start", "reason": "threshold"})]
            }
            "auto_compact_completed" => {
                let before = update["tokens_before"].as_u64().unwrap_or(0);
                let after = update["tokens_after"].as_u64();
                if let Some(used) = after {
                    self.context_used = Some(used);
                }
                let mut result = json!({
                    "summary": update["summary_preview"].as_str().unwrap_or_default(),
                    "tokensBefore": before,
                });
                if let Some(est) = after {
                    result["estimatedTokensAfter"] = json!(est);
                }
                vec![json!({
                    "type": "compaction_end",
                    "reason": "threshold",
                    "result": result,
                })]
            }
            _ => Vec::new(),
        }
    }
}
