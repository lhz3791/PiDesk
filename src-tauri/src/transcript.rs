//! Disk previews include every branch in append order. Live sessions must
//! still come from pi: only it knows the active branch and unsaved messages.
use crate::{
    agent::{Agent, Agents},
    history::History,
    sessions::scan,
};
use anyhow::Result;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

impl Agents {
    pub fn stored_messages(&self, path: &str) -> Result<Value> {
        let file = self.sessions.open(path)?;
        transcript(BufReader::new(file), &self.events.history)
    }
    pub fn live_messages(&self, agent: &Agent) -> Result<Value> {
        let path = agent.file();
        // Large sessions exceed the single-line RPC frame budget; read the saved
        // transcript directly instead of waiting on an overflowed `get_messages` reply.
        if let Some(file) = path.as_deref() {
            if let Ok(len) = self.sessions.open(file).and_then(|f| Ok(f.metadata()?.len())) {
                if len >= crate::rpc::MAX_STDOUT_LINE as u64 {
                    return self.stored_messages(file);
                }
            }
        }
        match agent.ask(json!({"type":"get_messages"})) {
            Ok(mut data) => Ok(self.events.history.rows(data["messages"].take())),
            Err(err) => {
                if err
                    .to_string()
                    .contains(crate::rpc::RPC_FRAME_OVERFLOW_ERROR)
                {
                    if let Some(file) = path.as_deref() {
                        return self.stored_messages(file);
                    }
                }
                Err(err)
            }
        }
    }
}

fn transcript(file: impl BufRead, history: &History) -> Result<Value> {
    let mut rows = Vec::new();
    scan(file, |line| {
        // An interrupted append can leave a partial line. Project each valid
        // entry before retaining it, rather than materializing a second history.
        let Ok(mut entry) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let id = entry.get_mut("id").map(Value::take);
        let Some(mut message) = replay(entry) else {
            return;
        };
        if let Some(id) = id.filter(Value::is_string) {
            message["entryId"] = id;
        }
        history.message(&mut message);
        rows.push(message);
    })?;
    Ok(Value::Array(rows))
}

fn replay(mut entry: Value) -> Option<Value> {
    let kind = entry["type"].as_str()?;
    if kind == "message" {
        return entry
            .get_mut("message")
            .filter(|m| m.is_object())
            .map(Value::take);
    }
    if !matches!(kind, "custom_message" | "compaction" | "branch_summary") {
        return None;
    }
    let timestamp = entry["timestamp"]
        .as_str()
        .and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
        .map_or(0, |t| (t.unix_timestamp_nanos() / 1_000_000) as i64);
    if kind == "custom_message" {
        let mut message = json!({"role":"custom", "customType":entry["customType"].as_str().unwrap_or_default(), "display":entry["display"] != false, "timestamp":timestamp});
        message["content"] = entry["content"].take();
        return Some(message);
    }
    entry["summary"].as_str()?;
    let mut message = if kind == "compaction" {
        json!({"role":"compactionSummary", "tokensBefore":entry["tokensBefore"].as_u64().unwrap_or_default(), "timestamp":timestamp})
    } else {
        json!({"role":"branchSummary", "fromId":entry["fromId"].as_str(), "timestamp":timestamp})
    };
    message["summary"] = entry["summary"].take();
    Some(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disk_read_preserves_branches_timestamps_and_ignores_invalid_lines() -> Result<()> {
        let data = br#"{"type":"session"}
{"type":"message","id":"u1","message":{"role":"user","content":"prompt","displayKey":"untrusted"}}
not-json
{"type":"custom_message","customType":"test","display":false,"content":"notice","timestamp":"1970-01-01T01:00:01.500+01:00"}
{"type":"compaction","summary":"summary","tokensBefore":123}
{"type":"branch_summary","summary":"other branch","fromId":"123"}
{"type":"compaction"}
{"type":"message","message":null}
{"type":"message","message":"#;
        let rows = transcript(&data[..], &History::default())?;
        assert_eq!(
            rows,
            json!([
                {"role":"user","entryId":"u1","content":"prompt"},
                {"role":"custom","customType":"test","content":"notice","display":false,"timestamp":1500},
                {"role":"compactionSummary","summary":"summary","tokensBefore":123,"timestamp":0},
                {"role":"branchSummary","summary":"other branch","fromId":"123","timestamp":0}
            ])
        );
        Ok(())
    }

    #[test]
    fn disk_rpc_and_live_events_share_one_projection_without_losing_display_data() -> Result<()> {
        let history = History::default();
        let messages = json!([
            {"role":"user","content":[{"type":"text","text":"prompt"},{"type":"image","data":"a".repeat(5000)}]},
            {"role":"assistant","usage":{"output":2},"diagnostics":{"large":"x".repeat(10000)},"content":[
                {"type":"thinking","thinking":"reason","thinkingSignature":"s".repeat(30000)},
                {"type":"text","text":"answer","textSignature":"s"},
                {"type":"toolCall","id":"a","name":"edit","arguments":{"path":"a"},"thoughtSignature":"s"}
            ]},
            {"role":"toolResult","toolCallId":"a","details":{"diff":"duplicate","patch":"+1"},"content":[{"type":"text","text":"t".repeat(10000)}]}
        ]);
        let mut input = Vec::new();
        for message in messages.as_array().unwrap() {
            serde_json::to_writer(&mut input, &json!({"type":"message","message":message}))?;
            input.push(b'\n');
        }
        let disk = transcript(input.as_slice(), &history)?;
        assert_eq!(disk, history.rows(messages.clone()));
        for (i, message) in messages.as_array().unwrap().iter().enumerate() {
            let mut event = json!({"type":"message_end","message":message});
            history.event(&mut event);
            assert_eq!(event["message"], disk[i]);
        }
        assert_eq!(
            disk[1]["content"][0],
            json!({"type":"thinking","thinking":"reason"})
        );
        assert_eq!(
            disk[1]["content"][1],
            json!({"type":"text","text":"answer"})
        );
        assert_eq!(disk[1]["content"][2]["arguments"]["path"], "a");
        assert_eq!(disk[1]["usage"]["output"], 2);
        assert_eq!(disk[2]["details"], json!({"patch":"+1"}));
        for i in [0, 2] {
            let key = disk[i]["displayKey"].as_str().unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&history.get(key).unwrap())?,
                messages[i]["content"]
            );
        }
        assert!(serde_json::to_vec(&disk)?.len() < input.len() / 40);
        Ok(())
    }
}
