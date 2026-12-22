//! Keep live steering and saved user messages in the same transcript order.
use super::*;

fn image_block(input: &Value) -> Option<Value> {
    if input["type"] != "image" {
        return None;
    }
    let url = input["url"].as_str()?;
    let (mime, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    if !mime.starts_with("image/") {
        return None;
    }
    Some(json!({"type": "image", "mimeType": mime, "data": data}))
}

impl CodexProjector {
    pub fn record_user_prompt(&mut self, text: &str, images: Option<&Value>) -> Vec<Value> {
        self.initial_prompt = Some(text.to_owned());
        let mut out = vec![
            json!({"type": "agent_start"}),
            json!({"type": "turn_start"}),
        ];
        let images = images
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let entry = self.register_prompt(None);
        self.push_user(text, images, now_ms(), &mut out, false, Some(entry));
        out
    }

    pub(super) fn user_item(
        &mut self,
        item: &Value,
        out: &mut Vec<Value>,
        silent: bool,
        boundary: Option<&str>,
    ) {
        let content = item["content"].as_array().map(Vec::as_slice).unwrap_or(&[]);
        let text = content
            .iter()
            .filter_map(|c| c["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        // Only turn/start has a local echo. Consume it once so a steer with
        // identical text still gets its own row.
        if !silent && self.initial_prompt.take().as_deref() == Some(&text) {
            return;
        }
        self.flush_assistant("stop", None, out, silent);
        let images = content.iter().filter_map(image_block).collect();
        let ts = item["startedAtMs"].as_i64().unwrap_or_else(now_ms);
        let entry = boundary.map(|id| self.register_prompt(Some(id)));
        self.push_user(&text, images, ts, out, silent, entry);
    }

    fn push_user(
        &mut self,
        text: &str,
        mut images: Vec<Value>,
        ts: i64,
        out: &mut Vec<Value>,
        silent: bool,
        entry: Option<String>,
    ) {
        self.note_first_message(text);
        let content = if images.is_empty() {
            Value::String(text.to_owned())
        } else {
            images.insert(0, json!({"type": "text", "text": text}));
            Value::Array(images)
        };
        let mut msg = json!({"role": "user", "content": content, "timestamp": ts});
        if let Some(id) = entry {
            msg["entryId"] = Value::String(id);
        }
        if !silent {
            out.push(json!({"type": "message_start", "message": msg}));
            out.push(json!({"type": "message_end", "message": msg}));
        }
        self.messages.push(msg);
    }
}
