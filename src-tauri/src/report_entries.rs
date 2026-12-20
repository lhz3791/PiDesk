//! Reduce each JSONL/RPC entry to the fields needed by the two header panels.
//! Keep the tree links even for hidden entries. Never send replay data, images,
//! signatures or full tool results to the tree builder in the WebView.
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Default)]
pub(crate) struct Reports {
    pub entries: Vec<Value>,
    pub usage: Vec<Value>,
    pub leaf: Value,
}

// Keep a little more than the tree builder's 160 UTF-16 units. It owns the
// final ellipsis, including the different limit on tool steps.
fn preview(text: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    let mut units = 0;
    for c in text.chars() {
        if (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}' {
            space = !out.is_empty();
            continue;
        }
        if space {
            out.push(' ');
            units += 1;
            space = false;
        }
        out.push(c);
        units += c.len_utf16();
        if units >= 161 {
            break;
        }
    }
    out
}

// JSON object order matters here: pi's first string argument describes the
// step. Reading it directly avoids sorting keys or keeping a whole write body.
#[derive(Default)]
struct Argument(Option<String>);

impl<'de> Deserialize<'de> for Argument {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct First;
        impl<'de> serde::de::Visitor<'de> for First {
            type Value = Argument;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("tool arguments")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Argument, A::Error> {
                use serde::de::IgnoredAny;
                let mut result = None;
                while map.next_key::<IgnoredAny>()?.is_some() {
                    if result.is_some() {
                        map.next_value::<IgnoredAny>()?;
                    } else if let Value::String(s) = map.next_value()? {
                        result = Some(preview(&s)).filter(|s| !s.is_empty());
                    }
                }
                Ok(Argument(result))
            }
        }
        d.deserialize_map(First)
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Block {
    r#type: Value,
    text: Value,
    id: Value,
    name: Value,
    arguments: Option<Argument>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Text(String),
    Blocks(Vec<Block>),
    Other(serde::de::IgnoredAny),
}

impl Content {
    fn outline(self, calls: bool) -> Value {
        match self {
            Self::Text(text) => Value::String(preview(&text)),
            Self::Blocks(blocks) => {
                let mut out = Vec::new();
                let mut text = String::new();
                for block in blocks {
                    if block.r#type == "text" && text.len() < 4 * 161 {
                        let part = preview(block.text.as_str().unwrap_or_default());
                        if !part.is_empty() {
                            text.push(' ');
                            text.push_str(&part);
                        }
                    } else if calls && block.r#type == "toolCall" && block.id.is_string() {
                        let mut call = json!({"type":"toolCall","id":block.id});
                        if block.name.is_string() {
                            call["name"] = block.name;
                        }
                        if let Some(arg) = block.arguments.and_then(|arg| arg.0) {
                            call["arguments"] = json!({"preview":arg});
                        }
                        out.push(call);
                    }
                }
                let text = preview(&text);
                if out.is_empty() {
                    return Value::String(text);
                }
                if !text.is_empty() {
                    out.push(json!({"type":"text","text":text}));
                }
                Value::Array(out)
            }
            Self::Other(_) => Value::Null,
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Entry {
    id: Value,
    parent_id: Value,
    r#type: Value,
    timestamp: Value,
    message: Option<Message>,
    summary: Value,
    content: Option<Content>,
    custom_type: Value,
    target_id: Value,
    label: Value,
    usage: Value,
    provider: Value,
    model: Value,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Message {
    role: Value,
    timestamp: Value,
    content: Option<Content>,
    stop_reason: Value,
    error_message: Value,
    tool_name: Value,
    command: Value,
    tool_call_id: Value,
    provider: Value,
    model: Value,
    response_model: Value,
    usage: Value,
}

fn copy_strings(row: &mut Value, fields: &[(&str, &Value)]) {
    for &(key, value) in fields {
        if value.is_string() {
            row[key] = value.clone();
        }
    }
}

impl Reports {
    pub fn push(&mut self, entry: Entry) {
        let Some(kind) = entry.r#type.as_str() else {
            return;
        };
        let mut row = json!({"type":kind});
        if kind == "message" {
            let msg = entry.message.unwrap_or_default();
            if !msg.usage.is_null() {
                let mut usage = json!({});
                copy_strings(
                    &mut usage,
                    &[
                        ("role", &msg.role),
                        ("provider", &msg.provider),
                        ("model", &msg.model),
                        ("responseModel", &msg.response_model),
                    ],
                );
                usage["usage"] = msg.usage;
                let mut record = json!({"type":kind});
                record["message"] = usage;
                self.usage.push(record);
            }
            let mut message = json!({});
            copy_strings(
                &mut message,
                &[
                    ("role", &msg.role),
                    ("stopReason", &msg.stop_reason),
                    ("toolName", &msg.tool_name),
                    ("toolCallId", &msg.tool_call_id),
                ],
            );
            if msg.timestamp.is_number() {
                message["timestamp"] = msg.timestamp;
            }
            if let Some(text) = msg.command.as_str() {
                message["command"] = Value::String(preview(text));
            }
            if let Some(text) = msg.error_message.as_str() {
                message["errorMessage"] = Value::String(preview(text));
            }
            if msg.role != "system" {
                if let Some(content) = msg.content {
                    message["content"] = content.outline(msg.role == "assistant");
                }
            }
            row["message"] = message;
        } else if matches!(kind, "usage" | "branch_summary" | "compaction")
            && !entry.usage.is_null()
        {
            let mut usage = json!({"type":kind});
            copy_strings(
                &mut usage,
                &[("provider", &entry.provider), ("model", &entry.model)],
            );
            usage["usage"] = entry.usage;
            self.usage.push(usage);
        }
        if kind == "session" || entry.id.as_str().is_none_or(str::is_empty) {
            return;
        }
        copy_strings(
            &mut row,
            &[
                ("parentId", &entry.parent_id),
                ("timestamp", &entry.timestamp),
                ("targetId", &entry.target_id),
                ("label", &entry.label),
                ("customType", &entry.custom_type),
            ],
        );
        if let Some(summary) = entry.summary.as_str() {
            row["summary"] = Value::String(preview(summary));
        }
        if kind == "custom_message" {
            if let Some(content) = entry.content {
                row["content"] = content.outline(false);
            }
        }
        self.leaf = entry.id.clone();
        row["id"] = entry.id;
        self.entries.push(row);
    }
}
