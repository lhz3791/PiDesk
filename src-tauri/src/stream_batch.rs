//! Compact only adjacent updates from the same pi process before WebKit IPC.
//! The transcript samples previews, but lifecycle and dialog events must
//! never wait on a display timer or be dropped with a superseded snapshot.
use serde_json::Value;
use std::time::Duration;

fn delta(event: &Value) -> Option<&Value> {
    if event["type"] != "message_update" {
        return None;
    }
    let update = &event["assistantMessageEvent"];
    match update["type"].as_str()? {
        "text_delta" | "thinking_delta" | "toolcall_delta"
            if update["contentIndex"].is_u64() && update["delta"].is_string() =>
        {
            Some(update)
        }
        _ => None,
    }
}

pub fn has_token(record: &Value) -> bool {
    delta(record).is_some_and(|u| u["delta"] != "")
}

pub fn window(first: &Value) -> Duration {
    // A partial shell result is a complete snapshot; streamed arguments
    // update a character count only. Prose needs a faster first impression.
    Duration::from_millis(match delta(first).and_then(|d| d["type"].as_str()) {
        Some("toolcall_delta") => 96,
        Some(_) => 48,
        None if first["type"] == "tool_execution_update" => 96,
        None => 16,
    })
}

pub fn boundary(event: &Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some(
            "message_end"
                | "agent_settled"
                | "tool_execution_end"
                | "queue_update"
                | "compaction_start"
                | "compaction_end"
                | "auto_compaction_start"
                | "auto_compaction_end"
        )
    )
}

// A growing shell can send its entire output for each new line. Apply the
// existing display limit before IPC for plain text snapshots. Count UTF-16
// units as JS does and never split a Unicode scalar at the boundary.
pub fn reduce_preview(event: &mut Value) {
    // Output snapshots repeat pi's initial arguments. ACP may send a
    // separate input-only update with the first actual command.
    if event["type"] != "tool_execution_update" || event.get("partialResult").is_none() {
        return;
    }
    if let Some(map) = event.as_object_mut() {
        map.remove("args");
    }
    let Some(blocks) = event
        .pointer_mut("/partialResult/content")
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    if blocks.len() != 1 || blocks[0]["type"] != "text" {
        return;
    }
    if let Value::String(text) = &mut blocks[0]["text"] {
        if text.len() <= 20_000 {
            return;
        }
        let mut units = 0;
        if let Some((i, _)) = text.char_indices().find(|(_, c)| {
            units += c.len_utf16();
            units > 20_000
        }) {
            text.truncate(i);
            text.push_str("\n… truncated in view");
        }
    }
}

// Run after merging so first-token detection and usage boundaries still
// see pi's original events. The preview counts JS UTF-16 units, not bytes;
// message_end and tool_execution_start carry the authoritative arguments.
pub fn project_update(update: &mut Value) {
    match update["type"].as_str() {
        Some("toolcall_delta") => {
            if let Some(delta) = update["delta"].as_str().filter(|s| s.len() >= 64) {
                let chars = delta.encode_utf16().count();
                if let Some(fields) = update.as_object_mut() {
                    fields.remove("delta");
                    fields.insert("type".into(), Value::from("toolcall_progress"));
                    fields.insert("chars".into(), Value::from(chars));
                }
            }
        }
        Some("toolcall_end") if update["toolCall"].is_object() => {
            update["toolCall"]["arguments"] = serde_json::json!({});
        }
        Some("done") => {
            if let Some(fields) = update.as_object_mut() {
                fields.remove("message");
            }
        }
        _ => (),
    }
}

fn supersedes(previous: &Value, next: &Value) -> bool {
    // A tool's partialResult replaces, rather than appends to, the text in
    // the chip. Keep non-text results: later updates may not repeat images.
    let text_only = |event: &Value| {
        event["partialResult"]["content"]
            .as_array()
            .is_some_and(|blocks| blocks.iter().all(|block| block["type"] == "text"))
    };
    previous["type"] == "tool_execution_update"
        && next["type"] == previous["type"]
        && previous["toolCallId"].is_string()
        && previous["toolCallId"] == next["toolCallId"]
        && text_only(previous)
        && text_only(next)
}

pub fn push(batch: &mut Vec<Value>, mut record: Value) {
    // Older pi versions used a separate event name for automatic compaction.
    // The native run tracker and the WebView must see the same lifecycle.
    match record["type"].as_str() {
        Some("auto_compaction_start") => record["type"] = "compaction_start".into(),
        Some("auto_compaction_end") => record["type"] = "compaction_end".into(),
        _ => {}
    }
    if let Some(last) = batch.last_mut() {
        if supersedes(last, &record) {
            *last = record;
            return;
        }
        if let (Some(a), Some(b)) = (delta(last), delta(&record)) {
            if a["type"] == b["type"]
                && a["contentIndex"] == b["contentIndex"]
                && last.get("usage") == record.get("usage")
            {
                if let Value::String(text) = &mut last["assistantMessageEvent"]["delta"] {
                    text.push_str(b["delta"].as_str().unwrap());
                    return;
                }
            }
        }
    }
    batch.push(record);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tool_progress_counts_utf16_without_forwarding_large_argument_copies() {
        let mut delta =
            json!({"type":"toolcall_delta","contentIndex":1,"delta":"字😃".repeat(5000)});
        project_update(&mut delta);
        assert_eq!(
            delta,
            json!({"type":"toolcall_progress","contentIndex":1,"chars":15000})
        );
        let mut end = json!({"type":"toolcall_end","toolCall":{"id":"x","name":"write","arguments":{"content":"a".repeat(10000)}}});
        project_update(&mut end);
        assert_eq!(
            end["toolCall"],
            json!({"id":"x","name":"write","arguments":{}})
        );
        let mut text = json!({"type":"text_delta","delta":"x".repeat(1000)});
        project_update(&mut text);
        assert_eq!(text["delta"], "x".repeat(1000));
    }

    fn update(kind: &str, index: u32, text: &str) -> Value {
        json!({"type":"message_update","assistantMessageEvent":{"type":kind,"contentIndex":index,"delta":text}})
    }

    #[test]
    fn compacts_text_without_crossing_usage_content_or_message_boundaries() {
        let mut batch = Vec::new();
        for _ in 0..64 {
            push(&mut batch, update("text_delta", 0, "字🙂"));
        }
        assert_eq!(batch, [update("text_delta", 0, &"字🙂".repeat(64))]);
        let mut usage = update("text_delta", 0, ".");
        usage["usage"] = json!({"output":5});
        push(&mut batch, usage);
        push(&mut batch, update("thinking_delta", 0, "t"));
        push(&mut batch, update("toolcall_delta", 0, "a"));
        push(&mut batch, update("toolcall_delta", 1, "b"));
        push(&mut batch, json!({"type":"message_end"}));
        push(&mut batch, update("toolcall_delta", 1, "c"));
        assert_eq!(batch.len(), 7);
        assert_eq!(batch[1]["usage"]["output"], 5);
        assert_eq!(batch[5]["type"], "message_end");
    }

    #[test]
    fn bounds_partial_output_but_not_the_final_result() {
        let mut partial = json!({"type":"tool_execution_update","args":{"command":"repeated"},"partialResult":{"content":[{"type":"text","text":"😀".repeat(30000)}]}});
        assert_eq!(window(&partial).as_millis(), 96);
        assert!(!boundary(&partial));
        reduce_preview(&mut partial);
        assert!(partial.get("args").is_none());
        assert_eq!(
            partial["partialResult"]["content"][0]["text"],
            format!("{}\n… truncated in view", "😀".repeat(10000))
        );
        let mut end = json!({"type":"tool_execution_end","result":{"content":[{"type":"text","text":"x".repeat(40000)}]}});
        assert!(boundary(&end));
        reduce_preview(&mut end);
        assert_eq!(
            end["result"]["content"][0]["text"].as_str().unwrap().len(),
            40000
        );
    }

    #[test]
    fn replaces_only_consecutive_text_snapshots_of_one_tool() {
        let partial = |id: &str, kind: &str, value: &str| json!({"type":"tool_execution_update","toolCallId":id,"partialResult":{"content":[{"type":kind,"text":value}]}});
        let mut batch = Vec::new();
        push(&mut batch, partial("a", "text", "one"));
        push(&mut batch, partial("a", "text", "one two"));
        push(&mut batch, partial("b", "text", "three"));
        push(&mut batch, partial("b", "image", "four"));
        push(&mut batch, partial("b", "text", "five"));
        assert_eq!(batch.len(), 4);
        assert_eq!(batch[0], partial("a", "text", "one two"));
        assert_eq!(batch[2], partial("b", "image", "four"));
    }
}
