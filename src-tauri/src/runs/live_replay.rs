//! Display events missing from get_messages when another view joins mid-response.
//! Keep only the unfinished assistant and the latest preview of each running tool.
use crate::stream_batch;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
};

#[derive(Default)]
pub(super) struct LiveReplay {
    through: u64,
    assistant: Vec<Value>,
    tools: BTreeMap<String, (Value, Option<Value>)>,
    /// User rows announced before their turn boundary (for example ACP steers).
    users: Vec<Value>,
}

impl LiveReplay {
    pub(super) fn record(&mut self, event: &mut Value) {
        // A recovered backend can keep its session key. Never reuse a sequence
        // number, even when the Run is replaced.
        static NEXT: AtomicU64 = AtomicU64::new(1);
        self.through = NEXT.fetch_add(1, Ordering::Relaxed);
        event["eventSeq"] = self.through.into();
        match event["type"].as_str() {
            Some("agent_start" | "agent_settled") => self.clear(),
            Some("message_start") if event["message"]["role"] == "user" && event["steer"] == true => {
                self.users.push(event.clone());
            }
            Some("message_end") if event["message"]["role"] == "user" => {
                let index = self
                    .users
                    .iter()
                    .position(|pending| pending["message"] == event["message"])
                    .or_else(|| {
                        self.users
                            .iter()
                            .position(|pending| pending["message"]["content"] == event["message"]["content"])
                    });
                if let Some(index) = index {
                    self.users.remove(index);
                }
            }
            Some("message_start" | "message_end") if event["message"]["role"] == "assistant" => {
                self.assistant.clear();
                if event["type"] == "message_start" {
                    self.assistant.push(event.clone());
                }
            }
            Some("message_update") => {
                self.update(&event["assistantMessageEvent"]);
            }
            Some("tool_execution_start") => {
                if let Some(id) = event["toolCallId"].as_str() {
                    self.tools.insert(id.to_owned(), (event.clone(), None));
                }
            }
            Some("tool_execution_update") => {
                let Some(id) = event["toolCallId"].as_str() else {
                    return;
                };
                if let Some((start, preview)) = self.tools.get_mut(id) {
                    if let Some(args) = event.get("args") {
                        start["args"] = args.clone();
                    }
                    if event.get("partialResult").is_some() {
                        *preview = Some(event.clone());
                    }
                }
            }
            Some("tool_execution_end") => {
                if let Some(id) = event["toolCallId"].as_str() {
                    self.tools.remove(id);
                }
            }
            _ => {}
        }
    }

    fn update(&mut self, update: &Value) {
        // Retain only display fields. Provider events can repeat an entire
        // partial message, and tool argument deltas only drive a counter.
        let mut part = json!({"type":"message_update"});
        let data = &mut part["assistantMessageEvent"];
        let index = &update["contentIndex"];
        if matches!(
            update["type"].as_str(),
            Some("toolcall_delta" | "toolcall_progress")
        ) {
            let chars = update["chars"].as_u64().unwrap_or_else(|| {
                update["delta"]
                    .as_str()
                    .unwrap_or_default()
                    .encode_utf16()
                    .count() as u64
            });
            if let Some(last) = self.assistant.last_mut() {
                let prev = &mut last["assistantMessageEvent"];
                if prev["type"] == "toolcall_progress" && prev["contentIndex"] == *index {
                    prev["chars"] = prev["chars"]
                        .as_u64()
                        .unwrap_or_default()
                        .saturating_add(chars)
                        .into();
                    return;
                }
            }
            *data = json!({"type":"toolcall_progress","contentIndex":index,"chars":chars});
        } else {
            *data = json!({"type":update["type"]});
            for field in [
                "contentIndex",
                "delta",
                "content",
                "id",
                "toolName",
                "toolCall",
                "error",
                "reason",
            ] {
                if let Some(value) = update.get(field) {
                    data[field] = value.clone();
                }
            }
        }
        stream_batch::push(&mut self.assistant, part);
    }

    pub(super) fn clear(&mut self) {
        self.assistant.clear();
        self.tools.clear();
        self.users.clear();
    }

    pub(super) fn snapshot(&self) -> Value {
        let mut events = self.assistant.clone();
        for (start, preview) in self.tools.values() {
            events.push(start.clone());
            events.extend(preview.iter().cloned());
        }
        events.extend(self.users.iter().cloned());
        let mut snapshot = json!({"through": self.through});
        snapshot["events"] = Value::Array(events);
        snapshot
    }
}

#[test]
fn compact_updates_keep_latest_tool_status_and_drop_finished_work() {
    let mut live = LiveReplay::default();
    for text in ["a", "b"] {
        live.record(
            &mut json!({"type":"message_update","assistantMessageEvent":{
                "type":"text_delta","contentIndex":0,"delta":text,"partial":"unneeded"
            }}),
        );
    }
    for _ in 0..10 {
        live.record(
            &mut json!({"type":"message_update","assistantMessageEvent":{
                "type":"toolcall_delta","contentIndex":1,"delta":"😃"
            }}),
        );
    }
    live.record(&mut json!({"type":"tool_execution_start","toolCallId":"a","args":{}}));
    live.record(
        &mut json!({"type":"tool_execution_update","toolCallId":"a","args":{"cmd":"test"}}),
    );
    for text in ["first", "latest"] {
        live.record(&mut json!({"type":"tool_execution_update","toolCallId":"a","partialResult":{"content":text}}));
    }
    let events = &live.snapshot()["events"];
    assert_eq!(events.as_array().unwrap().len(), 4);
    assert_eq!(
        events[0]["assistantMessageEvent"],
        json!({"type":"text_delta","contentIndex":0,"delta":"ab"})
    );
    assert_eq!(events[1]["assistantMessageEvent"]["chars"], 20);
    assert_eq!(events[2]["args"]["cmd"], "test");
    assert_eq!(events[3]["partialResult"]["content"], "latest");
    live.record(&mut json!({"type":"tool_execution_end","toolCallId":"a"}));
    assert_eq!(live.snapshot()["events"].as_array().unwrap().len(), 2);
    live.record(&mut json!({"type":"agent_settled","aborted":true}));
    assert_eq!(live.snapshot()["events"], json!([]));
}

#[test]
fn keeps_pending_steer_users_for_mid_turn_join_snapshots() {
    let mut live = LiveReplay::default();
    live.record(&mut json!({"type":"message_start","steer":true,
        "message":{"role":"user","content":"redirect","timestamp":1}}));
    live.record(&mut json!({"type":"message_start",
        "message":{"role":"assistant","content":[],"timestamp":2}}));
    let snapshot = live.snapshot();
    let events = snapshot["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["message"]["role"], "assistant");
    assert_eq!(events[1]["message"]["role"], "user");
    assert_eq!(events[1]["steer"], true);
    live.record(&mut json!({"type":"message_end",
        "message":{"role":"user","content":"redirect","timestamp":1}}));
    assert_eq!(live.snapshot()["events"].as_array().unwrap().len(), 1);
    live.record(&mut json!({"type":"agent_settled","aborted":true}));
    assert_eq!(live.snapshot()["events"], json!([]));
}
