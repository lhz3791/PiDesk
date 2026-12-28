//! Disk previews include every branch in append order. Live sessions must
//! still come from pi: only it knows the active branch and unsaved messages.
use crate::{
    agent::{Agent, Agents},
    history::History,
    sessions::scan,
};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub const INITIAL_TRANSCRIPT_TAIL: usize = 80;
pub const TRANSCRIPT_PAGE_SIZE: usize = 80;
const MAX_TOOL_ALIGN_STEPS: usize = 40;

/// Slices `[start..end]` ending at `before` (or `rows.len()`), backing up past
/// any leading `toolResult` rows so a page never splits a tool result from its
/// preceding assistant `toolCall`. Returns `(page, offset, total)`.
pub fn slice_page(messages: Value, before: Option<usize>, limit: usize) -> (Value, usize, usize) {
    let Value::Array(mut rows) = messages else {
        return (messages, 0, 0);
    };
    let total = rows.len();
    let end = before.map_or(total, |b| b.min(total));
    let mut start = end.saturating_sub(limit);
    // Pi stores each step separately, while ACP and Codex can put all tool
    // results before one assistant message. Keep the latest turn together on
    // initial open so a long run has the same activity summary on every view.
    if end == total && limit == INITIAL_TRANSCRIPT_TAIL && start > 0 {
        if let Some(prompt) = rows.iter().rposition(|row| row["role"] == "user") {
            start = start.min(prompt);
        }
    }
    let mut steps = 0;
    while start > 0 && steps < MAX_TOOL_ALIGN_STEPS && rows[start]["role"] == "toolResult" {
        start -= 1;
        steps += 1;
    }
    if start == 0 && end == total {
        return (Value::Array(rows), 0, total);
    }
    let page = rows.drain(start..end).collect();
    (Value::Array(page), start, total)
}

#[cfg(test)]
pub fn slice_tail(messages: Value, limit: usize) -> (Value, usize, usize) {
    slice_page(messages, None, limit)
}

pub fn attach_transcript_tail(reply: &mut Value, messages: Value) {
    attach_page(reply, slice_page(messages, None, INITIAL_TRANSCRIPT_TAIL));
}

pub fn attach_page(reply: &mut Value, (tail, offset, total): (Value, usize, usize)) {
    reply["transcript"] = tail;
    if offset > 0 {
        reply["transcriptOffset"] = json!(offset);
        reply["transcriptTotal"] = json!(total);
    }
}

impl Agents {
    /// History contains only settled messages. Take the draft first, so a view
    /// can fold events arriving during the history read after this sequence.
    pub(crate) fn attach_open_view(
        &self,
        agent: &Agent,
        reply: &mut Value,
        include_idle_history: bool,
    ) -> Result<()> {
        {
            let run = agent.run.lock().unwrap();
            let running = run.streaming || reply["state"]["isStreaming"] == true;
            if !running && !include_idle_history {
                return Ok(());
            }
            reply["liveReplay"] = run.live_replay();
        }
        if reply.get("transcript").is_none() {
            if let Ok(page) = self.live_tail(agent) {
                attach_page(reply, page);
            }
        }
        ensure!(
            reply["sessionKey"] == agent.key() && self.target_ok(agent, true),
            "Session changed"
        );
        Ok(())
    }

    pub fn messages_page(&self, agent: &Agent, before: usize, limit: usize) -> Result<Value> {
        let (page, offset, total) = if agent.has_backend() {
            self.live_page(agent, Some(before), limit)?
        } else {
            let path = agent.file();
            ensure!(
                agent.harness == crate::harness::HarnessId::Pi,
                "agent is not running"
            );
            let messages = match path {
                Some(file) => self.stored_messages(&file)?,
                None => Value::Array(Vec::new()),
            };
            slice_page(messages, Some(before), limit)
        };
        Ok(json!({
            "messages": page,
            "offset": offset,
            "total": total,
            "hasMore": offset > 0,
        }))
    }

    pub fn stored_messages(&self, path: &str) -> Result<Value> {
        let file = self.sessions.open(path)?;
        transcript(BufReader::new(file), &self.events.history)
    }
    pub fn live_messages(&self, agent: &Agent) -> Result<Value> {
        Ok(self.live_page(agent, None, usize::MAX)?.0)
    }

    pub fn live_tail(&self, agent: &Agent) -> Result<(Value, usize, usize)> {
        self.live_page(agent, None, INITIAL_TRANSCRIPT_TAIL)
    }

    fn live_page(
        &self,
        agent: &Agent,
        before: Option<usize>,
        limit: usize,
    ) -> Result<(Value, usize, usize)> {
        // Pi returns the entire branch. Only hash and cache large tool results
        // for the page that will actually be sent to the renderer.
        let project = |mut data: Value| {
            let (rows, offset, total) = slice_page(data["messages"].take(), before, limit);
            (self.events.history.rows(rows), offset, total)
        };
        if agent.harness != crate::harness::HarnessId::Pi {
            return Ok(project(agent.backend()?.get_messages()?));
        }
        let stored = |path: &str| Ok(slice_page(self.stored_messages(path)?, before, limit));
        let path = agent.file();
        // Large sessions exceed the single-line RPC frame budget; read the saved
        // transcript directly instead of waiting on an overflowed `get_messages` reply.
        if let Some(file) = path.as_deref() {
            if let Ok(len) = self.sessions.open(file).and_then(|f| Ok(f.metadata()?.len())) {
                if len >= crate::rpc::MAX_STDOUT_LINE as u64 {
                    return stored(file);
                }
            }
        }
        match agent.ask(json!({"type":"get_messages"})) {
            Ok(data) => Ok(project(data)),
            Err(err) => {
                if err
                    .to_string()
                    .contains(crate::rpc::RPC_FRAME_OVERFLOW_ERROR)
                {
                    if let Some(file) = path.as_deref() {
                        return stored(file);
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

    #[test]
    fn slice_page_aligns_tool_results_and_pages_to_start() {
        let short = json!([{"role":"user"},{"role":"assistant"}]);
        let (page, offset, total) = slice_tail(short.clone(), 80);
        assert_eq!((page, offset, total), (short, 0, 2));

        let rows = json!([
            {"role":"user","i":0},
            {"role":"assistant","i":1},
            {"role":"toolResult","i":2},
            {"role":"toolResult","i":3},
            {"role":"assistant","i":4},
            {"role":"user","i":5}
        ]);
        // Limit 4 starts at index 2 (toolResult); should back up to index 1 (assistant).
        let (tail, off, tot) = slice_tail(rows.clone(), 4);
        assert_eq!(tot, 6);
        assert_eq!(off, 1);
        assert_eq!(tail.as_array().unwrap().len(), 5);
        assert_eq!(tail[0]["i"], 1);

        let (prev, off2, tot2) = slice_page(rows, Some(off), 4);
        assert_eq!(tot2, 6);
        assert_eq!(off2, 0);
        assert_eq!(prev, json!([{"role":"user","i":0}]));
    }
}
