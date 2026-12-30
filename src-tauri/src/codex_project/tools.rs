use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalKind {
    Command,
    FileChange,
    Permissions,
    LegacyExec,
    LegacyPatch,
}

impl ApprovalKind {
    pub fn from_method(method: &str) -> Option<Self> {
        match method {
            "item/commandExecution/requestApproval" => Some(Self::Command),
            "item/fileChange/requestApproval" => Some(Self::FileChange),
            "item/permissions/requestApproval" => Some(Self::Permissions),
            "execCommandApproval" => Some(Self::LegacyExec),
            "applyPatchApproval" => Some(Self::LegacyPatch),
            _ => None,
        }
    }
}

pub fn project_approval(dialog_id: &str, kind: ApprovalKind, params: &Value) -> Value {
    let pretty_non_null = |v: &Value| {
        if v.is_null() {
            String::new()
        } else {
            serde_json::to_string_pretty(v).unwrap_or_default()
        }
    };
    let command_text = |v: &Value| {
        v.as_str().map(str::to_owned).or_else(|| {
            v.as_array().map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(" ")
            })
        })
    };
    let file_change_preview = |p: &Value| {
        let mut lines = Vec::new();
        if let Some(changes) = p["changes"].as_array() {
            for c in changes {
                let path = c["path"].as_str().unwrap_or("file");
                let diff = c["diff"].as_str().unwrap_or("");
                lines.push(if diff.is_empty() {
                    path.to_owned()
                } else {
                    format!("{path}\n{diff}")
                });
            }
        } else if !p["fileChanges"].is_null() {
            lines.push(pretty_non_null(&p["fileChanges"]));
        }
        if lines.is_empty() {
            p["grantRoot"].as_str().unwrap_or("").to_owned()
        } else {
            lines.join("\n\n")
        }
    };
    let (title, tool_name, preview) = match kind {
        ApprovalKind::Command => (
            params["reason"]
                .as_str()
                .unwrap_or("Allow command execution"),
            "bash",
            command_text(&params["command"])
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| pretty_non_null(&params["commandActions"])),
        ),
        ApprovalKind::FileChange => (
            params["reason"].as_str().unwrap_or("Allow file changes"),
            "edit",
            file_change_preview(params),
        ),
        ApprovalKind::Permissions => (
            params["reason"]
                .as_str()
                .unwrap_or("Allow additional permissions"),
            "permissions",
            pretty_non_null(&params["permissions"]),
        ),
        ApprovalKind::LegacyExec => (
            params["reason"]
                .as_str()
                .unwrap_or("Allow command execution"),
            "bash",
            command_text(&params["command"]).unwrap_or_default(),
        ),
        ApprovalKind::LegacyPatch => (
            params["reason"].as_str().unwrap_or("Allow patch"),
            "edit",
            pretty_non_null(&params["fileChanges"]),
        ),
    };
    let mut req = json!({
        "type": "extension_ui_request",
        "id": dialog_id,
        "method": "permission",
        "title": title,
        "toolName": tool_name,
        "permissionOptions": [
            {"optionId": "accept", "name": "Allow once", "kind": "allow_once"},
            {"optionId": "acceptForSession", "name": "Allow for session", "kind": "allow_always"},
            {"optionId": "decline", "name": "Deny", "kind": "reject_once"},
            {"optionId": "cancel", "name": "Deny & stop", "kind": "reject_always"},
        ],
    });
    if !preview.is_empty() {
        req["toolPreview"] = Value::String(clamp_text(&preview, MAX_PREVIEW_BYTES));
    }
    req
}

pub fn build_approval_response(kind: ApprovalKind, params: &Value, response: &Value) -> Value {
    let choice = if response["cancelled"] == true {
        "cancel"
    } else {
        response["value"].as_str().unwrap_or("decline")
    };
    match kind {
        ApprovalKind::Command | ApprovalKind::FileChange => {
            let decision = match choice {
                "accept" | "acceptForSession" | "decline" | "cancel" => choice,
                _ => "decline",
            };
            json!({"decision": decision})
        }
        ApprovalKind::Permissions => {
            let granted = matches!(choice, "accept" | "acceptForSession");
            let scope = if choice == "acceptForSession" {
                "session"
            } else {
                "turn"
            };
            let permissions = if granted {
                params
                    .get("permissions")
                    .cloned()
                    .unwrap_or_else(|| json!({}))
            } else {
                json!({})
            };
            json!({"permissions": permissions, "scope": scope})
        }
        ApprovalKind::LegacyExec | ApprovalKind::LegacyPatch => {
            let decision = match choice {
                "accept" => json!("approved"),
                "acceptForSession" => json!("approved_for_session"),
                "cancel" => json!("abort"),
                _ => json!({"denied": {"rejection": "User denied"}}),
            };
            json!({"decision": decision})
        }
    }
}

pub(super) fn tool_descriptor(item: &Value) -> Option<(String, String, Value)> {
    let id = item["id"].as_str()?.to_owned();
    match item["type"].as_str()? {
        "commandExecution" => Some((
            id,
            "bash".to_owned(),
            json!({
                "command": item["command"].as_str().unwrap_or(""),
                "cwd": item["cwd"].as_str().unwrap_or(""),
            }),
        )),
        "fileChange" => {
            // The result already carries the full patch and can be fetched on demand.
            // A second copy in the assistant's arguments travels on every session open.
            let changes: Vec<_> = item["changes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|change| json!({"path": change["path"], "kind": change["kind"]}))
                .collect();
            Some((id, "edit".to_owned(), json!({"changes": changes})))
        }
        "mcpToolCall" => {
            let server = item["server"].as_str().unwrap_or("mcp");
            let tool = item["tool"].as_str().unwrap_or("call");
            Some((
                id,
                format!("{server}:{tool}"),
                item.get("arguments").cloned().unwrap_or(json!({})),
            ))
        }
        "webSearch" => Some((id, "web_search".to_owned(), json!({"query": item["query"]}))),
        "dynamicToolCall" => Some((
            id,
            item["tool"].as_str().unwrap_or("tool").to_owned(),
            item.get("arguments").cloned().unwrap_or(json!({})),
        )),
        "collabAgentToolCall" => Some((
            id,
            item["tool"].as_str().unwrap_or("agent").to_owned(),
            json!({"prompt": item["prompt"]}),
        )),
        "imageView" => Some((id, "image_view".to_owned(), json!({"path": item["path"]}))),
        _ => None,
    }
}

fn tool_result_summary(item: &Value, buffered: Option<String>) -> (String, bool) {
    let status = item["status"].as_str().unwrap_or("completed");
    match item["type"].as_str().unwrap_or("") {
        "commandExecution" => {
            let out = item["aggregatedOutput"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .or(buffered)
                .unwrap_or_default();
            let bad_exit = item["exitCode"].as_i64().is_some_and(|code| code != 0);
            (out, status == "failed" || bad_exit)
        }
        "fileChange" => {
            let mut lines = Vec::new();
            if let Some(changes) = item["changes"].as_array() {
                for c in changes {
                    let path = c["path"].as_str().unwrap_or("file");
                    let diff = c["diff"].as_str().unwrap_or("");
                    if diff.is_empty() {
                        lines.push(path.to_owned());
                    } else {
                        lines.push(format!("{path}\n{diff}"));
                    }
                }
            }
            let out = if lines.is_empty() {
                buffered.unwrap_or_default()
            } else {
                lines.join("\n\n")
            };
            (out, status != "completed")
        }
        "mcpToolCall" => {
            if !item["error"].is_null() {
                return (
                    serde_json::to_string_pretty(&item["error"]).unwrap_or_default(),
                    true,
                );
            }
            let text = item["result"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    serde_json::to_string_pretty(&item["result"]).unwrap_or_default()
                });
            (text, status == "failed")
        }
        "dynamicToolCall" => {
            let text = item["contentItems"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| c["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    serde_json::to_string_pretty(&item["contentItems"]).unwrap_or_default()
                });
            (text, status == "failed" || item["success"] == false)
        }
        "webSearch" => (
            serde_json::to_string_pretty(&item["results"]).unwrap_or_default(),
            false,
        ),
        _ => (buffered.unwrap_or_default(), status == "failed"),
    }
}

impl CodexProjector {
    pub(super) fn start_tool(
        &mut self,
        id: String,
        name: String,
        args: Value,
        out: &mut Vec<Value>,
        silent: bool,
    ) {
        if self.started_tools.contains_key(&id) {
            return;
        }
        self.ensure_assistant(out, silent);
        self.text_idx = None;
        self.thinking_idx = None;
        self.started_tools.insert(id.clone(), name.clone());
        let idx = self.blocks.len();
        self.blocks
            .push(json!({"type": "toolCall", "id": id, "name": name, "arguments": args}));
        if !silent {
            out.push(json!({
                "type": "message_update",
                "assistantMessageEvent": {
                    "type": "toolcall_start",
                    "contentIndex": idx,
                    "id": id,
                    "toolName": name,
                },
            }));
            let args_json = serde_json::to_string(&args).unwrap_or_default();
            if !args_json.is_empty() && args_json != "{}" {
                out.push(json!({
                    "type": "message_update",
                    "assistantMessageEvent": {
                        "type": "toolcall_delta",
                        "contentIndex": idx,
                        "delta": args_json,
                    },
                }));
            }
            out.push(json!({
                "type": "tool_execution_start",
                "toolCallId": id,
                "toolName": name,
                "args": args,
            }));
        }
    }

    pub(super) fn end_tool(&mut self, item: &Value, out: &mut Vec<Value>, silent: bool) {
        let Some((id, fallback_name, args)) = tool_descriptor(item) else {
            return;
        };
        if !self.started_tools.contains_key(&id) {
            self.start_tool(id.clone(), fallback_name.clone(), args, out, silent);
        }
        let name = self.started_tools.remove(&id).unwrap_or(fallback_name);
        let (text, is_error) = tool_result_summary(item, self.tool_outputs.remove(&id));
        let content = if text.is_empty() {
            json!([])
        } else {
            json!([{"type": "text", "text": text}])
        };
        self.messages.push(json!({
            "role": "toolResult",
            "toolCallId": id,
            "toolName": name,
            "content": content,
            "isError": is_error,
            "timestamp": now_ms(),
        }));
        if !silent {
            out.push(json!({
                "type": "tool_execution_end",
                "toolCallId": id,
                "toolName": name,
                "isError": is_error,
                "result": {"content": content},
            }));
        }
    }
}
